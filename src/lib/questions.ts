// Questions an AI step asks the person running it (v0.5.3). Mirrors
// `crates/core/src/questions.rs`: the questions block a step ends its reply
// with, the answers a person sends back and the prompt text both sides
// write. The shared fixture `src/test/questions-parity.json` pins the two
// sides together.
import { MAX_QUESTION_ROUNDS, type StoredNodeResult } from './workflow';

export { MAX_QUESTION_ROUNDS };

/** The fence info string that marks a questions block. */
export const QUESTIONS_FENCE = 'orchevia-questions';
/** A step attempt that ended by asking: not a result, the visit goes on. */
export const ASKING = 'asking';
/** The person's answers to the asking row before it (not an attempt). */
export const ANSWERED = 'answered';
/** A feedback check's row on its step (Rust `FEEDBACK_CHECK`): questions stay open. */
export const FEEDBACK_CHECK = 'checked';

export const DEFAULT_QUESTION_ROUNDS = 3;
export const MAX_QUESTIONS = 12;
export const MAX_OPTIONS = 8;
export const MAX_QUESTION_CHARS = 1000;
export const MAX_HEADER_CHARS = 40;
export const MAX_LABEL_CHARS = 200;
export const MAX_DESCRIPTION_CHARS = 500;
export const MAX_ID_CHARS = 40;
export const MAX_ANSWER_CHARS = 4000;
export const MAX_INTRO_CHARS = 4000;

/** Mirrors `QuestionOption` (an empty description is left out). */
export interface QuestionOption {
  label: string;
  description?: string;
}
/** Mirrors `Question` (empty fields are left out, as serde writes them). */
export interface Question {
  id: string;
  header?: string;
  question: string;
  options?: QuestionOption[];
  multiSelect?: boolean;
}
/** What an asking row records under `questions` in its metadata. */
export interface QuestionRound {
  round: number;
  intro?: string;
  items: Question[];
}
/** The answer to one question. No choice and no text: "decide yourself". */
export interface Answer {
  id: string;
  choices?: string[];
  text?: string;
}
export interface AskedRound {
  resultId: number;
  round: QuestionRound;
  answers: Answer[] | null;
}

export const isQuestionRow = (status: string): boolean =>
  status === ASKING || status === ANSWERED;

export const isSkippedAnswer = (answer: Answer): boolean =>
  (answer.choices ?? []).length === 0 && rustTrim(answer.text ?? '') === '';

/** The rounds a step may ask: its setting, else the default. */
export function allowedRounds(maxQuestionRounds: number | undefined): number {
  return Math.min(
    Math.max(maxQuestionRounds ?? DEFAULT_QUESTION_ROUNDS, 1),
    MAX_QUESTION_ROUNDS,
  );
}

// Rust's `str::trim` and `char::is_control`, so both sides cut text alike.
const rustTrim = (text: string): string =>
  text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
const rustTrimEnd = (text: string): string => text.replace(/\p{White_Space}+$/u, '');
const rustTrimStart = (text: string): string => text.replace(/^\p{White_Space}+/u, '');
const isControl = (c: string): boolean => /^\p{Cc}$/u.test(c);
const charCount = (text: string): number => Array.from(text).length;

/** Rust's `str::lines`: `\n` separated, one trailing `\r` dropped per line. */
function lines(text: string): string[] {
  if (text === '') return [];
  const parts = text.split('\n');
  if (parts[parts.length - 1] === '') parts.pop();
  return parts.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
}

function clean(text: string, max: number, multiline: boolean): string {
  const kept = Array.from(text)
    .filter((c) => !isControl(c) || (multiline && (c === '\n' || c === '\t')))
    .map((c) => (c === '\t' ? ' ' : c))
    .join('');
  const trimmed = rustTrim(kept);
  const chars = Array.from(trimmed);
  if (chars.length <= max) return trimmed;
  return `${rustTrimEnd(chars.slice(0, Math.max(max - 1, 0)).join(''))}…`;
}

function cleanId(raw: string | undefined, index: number): string {
  const id = Array.from(rustTrim(raw ?? ''))
    .map((c) => (/^[A-Za-z0-9_-]$/.test(c) ? c : '-'))
    .slice(0, MAX_ID_CHARS)
    .join('')
    .replace(/^-+|-+$/g, '');
  return id === '' ? `q${String(index + 1)}` : id;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function strField(value: unknown, keys: string[]): string | undefined {
  if (!isRecord(value)) return undefined;
  for (const key of keys) {
    const field = value[key];
    if (typeof field === 'string') return field;
  }
  return undefined;
}

function questionFromValue(value: unknown, index: number): Question | null {
  if (typeof value === 'string') {
    const question = clean(value, MAX_QUESTION_CHARS, true);
    return question === '' ? null : { id: `q${String(index + 1)}`, question };
  }
  const raw = strField(value, ['question', 'text', 'prompt']);
  if (raw === undefined || !isRecord(value)) return null;
  const question = clean(raw, MAX_QUESTION_CHARS, true);
  if (question === '') return null;
  const seen = new Set<string>();
  const options: QuestionOption[] = [];
  const list = Object.prototype.hasOwnProperty.call(value, 'options')
    ? value.options
    : value.choices;
  if (Array.isArray(list)) {
    for (const item of list as unknown[]) {
      if (options.length >= MAX_OPTIONS) break;
      let rawLabel: string | undefined;
      let rawDescription = '';
      if (typeof item === 'string') rawLabel = item;
      else {
        rawLabel = strField(item, ['label', 'value', 'title']);
        rawDescription = strField(item, ['description', 'detail']) ?? '';
      }
      if (rawLabel === undefined) continue;
      const label = clean(rawLabel, MAX_LABEL_CHARS, false);
      if (label === '' || seen.has(label.toLowerCase())) continue;
      seen.add(label.toLowerCase());
      const description = clean(rawDescription, MAX_DESCRIPTION_CHARS, true);
      options.push(description === '' ? { label } : { label, description });
    }
  }
  const multi = ['multiSelect', 'multiselect', 'multiple', 'multi_select'].some(
    (key) => value[key] === true,
  );
  const header = clean(
    strField(value, ['header', 'title', 'topic']) ?? '',
    MAX_HEADER_CHARS,
    false,
  );
  const out: Question = {
    id: cleanId(strField(value, ['id', 'key', 'name']), index),
    question,
  };
  if (header !== '') out.header = header;
  if (options.length > 0) out.options = options;
  if (multi && options.length > 1) out.multiSelect = true;
  return out;
}

function questionsFromLines(body: string): string[] {
  return lines(body)
    .map((raw) => {
      let line = rustTrim(raw).replace(/^[-*•]+/u, '');
      line = rustTrimStart(line);
      const digits = /^[0-9]*/.exec(line)?.[0].length ?? 0;
      const rest = line.slice(digits);
      return digits > 0 && (rest.startsWith('.') || rest.startsWith(')'))
        ? rustTrimStart(rest.slice(1))
        : line;
    })
    .filter((line) => line !== '');
}

function questionsFromBody(body: string): Question[] {
  let items: unknown[];
  let parsed: unknown;
  let ok = true;
  try {
    parsed = JSON.parse(rustTrim(body));
  } catch {
    ok = false;
  }
  if (ok && Array.isArray(parsed)) items = parsed as unknown[];
  else if (ok && isRecord(parsed))
    items = Array.isArray(parsed.questions) ? (parsed.questions as unknown[]) : [parsed];
  else items = questionsFromLines(body);
  const ids = new Set<string>();
  const out: Question[] = [];
  items.forEach((item, index) => {
    if (out.length >= MAX_QUESTIONS) return;
    const question = questionFromValue(item, index);
    if (!question) return;
    const base = question.id;
    let n = 2;
    while (ids.has(question.id)) {
      question.id = `${base}-${String(n)}`;
      n += 1;
    }
    ids.add(question.id);
    out.push(question);
  });
  return out;
}

/**
 * The last questions block in a step's reply, with the text before it;
 * `null` when there is no block or it holds no question.
 */
export function parseQuestions(
  reply: string,
): { intro: string; questions: Question[] } | null {
  const all = lines(reply);
  let found: [number, number] | null = null;
  let index = 0;
  while (index < all.length) {
    const line = rustTrim(all[index] ?? '');
    if (
      line.startsWith('```') &&
      rustTrim(line.slice(3)).replace(/[A-Z]/g, (c) => c.toLowerCase()) ===
        QUESTIONS_FENCE
    ) {
      let close = all.length;
      for (let j = index + 1; j < all.length; j += 1) {
        if (rustTrim(all[j] ?? '') === '```') {
          close = j;
          break;
        }
      }
      found = [index, close];
      index = close;
    }
    index += 1;
  }
  if (!found) return null;
  const [open, close] = found;
  const questions = questionsFromBody(all.slice(open + 1, close).join('\n'));
  if (questions.length === 0) return null;
  return {
    intro: clean(all.slice(0, open).join('\n'), MAX_INTRO_CHARS, true),
    questions,
  };
}

const titleOf = (question: Question): string =>
  question.header !== undefined && question.header !== ''
    ? question.header
    : question.question;

/**
 * Check and tidy answers to `questions` like the engine does; returned in
 * question order, a question left out answered "decide yourself".
 */
export function validateAnswers(questions: Question[], answers: Answer[]): Answer[] {
  const seen = new Set<string>();
  for (const answer of answers) {
    const question = questions.find((q) => q.id === answer.id);
    if (!question) throw new Error(`There is no question '${answer.id}' to answer.`);
    if (seen.has(answer.id))
      throw new Error(`Question '${answer.id}' is answered twice.`);
    seen.add(answer.id);
    if (charCount(answer.text ?? '') > MAX_ANSWER_CHARS)
      throw new Error(`Answers must be at most ${String(MAX_ANSWER_CHARS)} characters.`);
    const choices = answer.choices ?? [];
    if (question.multiSelect !== true && choices.length > 1)
      throw new Error(`'${titleOf(question)}' takes one choice.`);
    for (const choice of choices)
      if (!(question.options ?? []).some((o) => o.label === choice))
        throw new Error(`'${choice}' is not one of the choices.`);
  }
  return questions.map((question) => {
    const given = answers.find((a) => a.id === question.id);
    const choices: string[] = [];
    for (const choice of given?.choices ?? [])
      if (!choices.includes(choice)) choices.push(choice);
    const text = clean(given?.text ?? '', MAX_ANSWER_CHARS, true);
    const out: Answer = { id: question.id };
    if (choices.length > 0) out.choices = choices;
    if (text !== '') out.text = text;
    return out;
  });
}

/** Steps whose latest row is an unanswered question. */
export function openQuestions(rows: StoredNodeResult[]): Set<string> {
  const latest = new Map<string, string>();
  // A feedback check on the step neither answers nor replaces its questions.
  for (const row of rows)
    if (row.status !== FEEDBACK_CHECK) latest.set(row.nodeId, row.status);
  return new Set([...latest].filter(([, status]) => status === ASKING).map(([id]) => id));
}

function metadataOf(row: StoredNodeResult): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(row.structuredJson ?? '');
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function readQuestion(value: unknown): Question | null {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.question !== 'string'
  )
    return null;
  const out: Question = { id: value.id, question: value.question };
  if (typeof value.header === 'string' && value.header !== '') out.header = value.header;
  if (Array.isArray(value.options)) {
    const options = (value.options as unknown[]).flatMap((o): QuestionOption[] =>
      isRecord(o) && typeof o.label === 'string'
        ? [
            typeof o.description === 'string' && o.description !== ''
              ? { label: o.label, description: o.description }
              : { label: o.label },
          ]
        : [],
    );
    if (options.length > 0) out.options = options;
  }
  if (value.multiSelect === true) out.multiSelect = true;
  return out;
}

/** A row's question round, from its metadata. */
export function roundOf(row: StoredNodeResult): QuestionRound | null {
  const value = metadataOf(row)?.questions;
  if (!isRecord(value) || typeof value.round !== 'number' || !Array.isArray(value.items))
    return null;
  const items: Question[] = [];
  for (const item of value.items as unknown[]) {
    const question = readQuestion(item);
    if (!question) return null;
    items.push(question);
  }
  const round: QuestionRound = { round: value.round, items };
  if (typeof value.intro === 'string' && value.intro !== '') round.intro = value.intro;
  return round;
}

/** A row's answers, from its metadata. */
export function answersOf(row: StoredNodeResult): Answer[] | null {
  const value = metadataOf(row)?.answers;
  if (!Array.isArray(value)) return null;
  return (value as unknown[]).flatMap((a): Answer[] => {
    if (!isRecord(a) || typeof a.id !== 'string') return [];
    const out: Answer = { id: a.id };
    if (Array.isArray(a.choices))
      out.choices = (a.choices as unknown[]).filter(
        (c): c is string => typeof c === 'string',
      );
    if (typeof a.text === 'string' && a.text !== '') out.text = a.text;
    return [out];
  });
}

const RESULT_STATUSES = [
  'succeeded',
  'failed',
  'skipped',
  'cancelled',
  'approved',
  'rejected',
];

/** The question rounds of a step's current visit, in order. */
export function visitHistory(rows: StoredNodeResult[], nodeId: string): AskedRound[] {
  let history: AskedRound[] = [];
  // A question about a second opinion is one of Orchevia, not of the step.
  let theirs = false;
  for (const row of rows) {
    if (row.nodeId !== nodeId) continue;
    if (row.status === ASKING) {
      theirs = asksAboutOpinions(row);
      const round = theirs ? null : roundOf(row);
      if (round) history.push({ resultId: row.id, round, answers: null });
    } else if (row.status === ANSWERED) {
      const last = theirs ? undefined : history[history.length - 1];
      if (last) last.answers = answersOf(row) ?? [];
    } else if (RESULT_STATUSES.includes(row.status)) history = [];
  }
  return history;
}

/** Whether a row asks the person about opinions that do not agree. */
export const asksAboutOpinions = (row: StoredNodeResult): boolean =>
  row.status === ASKING && metadataOf(row)?.secondOpinion !== undefined;

/** What a step is told about asking, or about not asking any more. */
export function protocolSection(asked: number, allowed: number): string {
  if (asked >= allowed)
    return '\n\n---\nQuestions: you have asked all the questions this step allows. Do not ask more and do not wait for answers: decide anything still open yourself, say briefly what you assumed, and do the work.';
  return (
    `\n\n---\nQuestions for the person running this step (round ${String(asked + 1)} of ${String(allowed)}):\n` +
    'If you need something only the person can tell you (a choice, a preference, a fact you cannot find), ask instead of guessing. This includes the questions a skill or plugin would ask: this run cannot show AskUserQuestion or any interactive prompt, so ask here. Ask everything you need at once, then stop without starting the work. End your reply with exactly one block like this:\n' +
    `\`\`\`${QUESTIONS_FENCE}\n` +
    '{"questions":[{"id":"audience","header":"Audience","question":"Who will read this?","options":[{"label":"Developers","description":"Technical detail is welcome"},{"label":"Executives"}],"multiSelect":false}]}\n' +
    '```\n' +
    `Each question has a short header (at most ${String(MAX_HEADER_CHARS)} characters), the question, and 2 to 6 options when there are natural choices (the person can always type their own answer). Set multiSelect to true when several options can apply. At most ${String(MAX_QUESTIONS)} questions. If you need nothing more, do the work and leave the block out.`
  );
}

/** The earlier rounds of this visit with the person's answers. */
export function historySection(history: AskedRound[]): string {
  let out = '';
  for (const asked of history) {
    out += `\n\n---\nYour questions in round ${String(asked.round.round)} and the person's answers:`;
    if (asked.round.intro !== undefined && asked.round.intro !== '')
      out += `\nWhat you wrote before asking:\n${asked.round.intro}`;
    asked.round.items.forEach((question, index) => {
      const title =
        question.header !== undefined && question.header !== ''
          ? `${question.header} — ${question.question}`
          : question.question;
      out += `\n${String(index + 1)}. ${title}`;
      const answer = asked.answers?.find((a) => a.id === question.id);
      if (answer && !isSkippedAnswer(answer)) {
        const parts: string[] = [];
        if ((answer.choices ?? []).length > 0)
          parts.push((answer.choices ?? []).join('; '));
        const text = rustTrim(answer.text ?? '');
        if (text !== '') parts.push(text);
        out += `\n   Answer: ${parts.join(' — ')}`;
      } else out += '\n   No answer: decide this yourself and say what you assumed.';
    });
  }
  return out;
}

/** An unanswered round waiting in a run, for the Runs page and the Inbox. */
export interface PendingQuestions {
  nodeId: string;
  resultId: number;
  round: QuestionRound;
  /** Rounds this visit asked before, with their answers. */
  earlier: AskedRound[];
  /** The step can send or change something, and may have done so before it asked. */
  mayHaveActed: boolean;
}

/** Whether a step that asks was at something that others see (`program_ended`). */
function mayHaveActed(row: StoredNodeResult | undefined): boolean {
  const about = row === undefined ? null : metadataOf(row);
  return (
    typeof about?.sent === 'number' &&
    about.notDispatched !== true &&
    about.untouched !== true
  );
}

/** Every step of a run that waits for answers, in the order they asked. */
export function pendingQuestions(rows: StoredNodeResult[]): PendingQuestions[] {
  const open = openQuestions(rows);
  const out: PendingQuestions[] = [];
  for (const nodeId of open) {
    const asked = rows
      .filter((row) => row.nodeId === nodeId && row.status === ASKING)
      .at(-1);
    if (asked !== undefined && asksAboutOpinions(asked)) {
      const round = roundOf(asked);
      if (round)
        out.push({
          nodeId,
          resultId: asked.id,
          round,
          earlier: [],
          mayHaveActed: mayHaveActed(asked),
        });
      continue;
    }
    const history = visitHistory(rows, nodeId);
    const last = history[history.length - 1];
    if (!last || last.answers !== null) continue;
    out.push({
      nodeId,
      resultId: last.resultId,
      round: last.round,
      earlier: history.slice(0, -1),
      mayHaveActed: mayHaveActed(asked),
    });
  }
  return out.sort((a, b) => a.resultId - b.resultId);
}
