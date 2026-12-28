/**
 * The steps around the review of a pull request (v1.3.0): who is asked, what a
 * step that waits for a review tells, and the answers to its conversations.
 * Mirrors `reviews.rs` and `engine/reviewing.rs` in the core.
 */
import type { PlannedAction } from './exact';
import { REVIEW_VALUES, waitsForReview } from './file-step';
import { listItems } from './nested';
import { isRecord } from './run-controls';
import type { GitHubOp, WorkflowNode } from './workflow';

/** The decisions, for a condition. */
export const DECISIONS = [
  'approved',
  'changesAsked',
  'commented',
  'none',
  'notYet',
] as const;
export type Decision = (typeof DECISIONS)[number];

/** An open conversation, as later steps read it. */
export interface Conversation {
  id: string;
  file: string;
  /** `null`: it is about the whole file. */
  line: number | null;
  who: string;
  text: string;
  link: string;
}

/** `src/cart.ts, line 12`. */
export const placeOf = ({ file, line }: Conversation): string =>
  line === null ? file : `${file}, line ${String(line)}`;

const plainName = (name: string): string =>
  name
    .trim()
    .replace(/^@/, '')
    .replace(/\[bot\]$/, '');

function parsed(text: string): unknown {
  try {
    return JSON.parse(text.trim());
  } catch {
    return undefined;
  }
}

/** The people and teams in a text, each once (`names_in`). */
export function namesIn(text: string): string[] {
  const list = parsed(text);
  const all =
    Array.isArray(list) && list.every((one) => typeof one === 'string')
      ? list
      : text.split(/[\s,;]+/);
  const names: string[] = [];
  for (const given of all) {
    const name = plainName(given);
    if (name === '' || names.some((one) => one.toLowerCase() === name.toLowerCase()))
      continue;
    const parts = name.split('/');
    if (parts.length > 2 || !parts.every((part) => /^[a-z0-9_][\w.-]*$/i.test(part)))
      throw new Error(
        `“${name}” is not a name on GitHub. Write names such as alice, and teams such as acme/platform.`,
      );
    names.push(name);
  }
  if (names.length === 0)
    throw new Error('There is no name of a person or a team to ask for a review.');
  return names;
}

export interface Answer {
  id: string;
  /** Empty: nothing is written, and the conversation stays as it is. */
  answer: string;
  solved: boolean;
}

const FORM =
  'The answers must be a JSON list such as [{"id": "…", "answer": "…", "solved": true}], with the id of each conversation.';

/** The answers in the text of a step (`answers_in`). */
export function answersIn(text: string): Answer[] {
  const alone = parsed(text);
  const list = isRecord(alone) ? { items: [text] } : listItems(text);
  if ('error' in list) throw new Error(list.error);
  const all: Answer[] = [];
  for (const item of list.items) {
    const value = parsed(item);
    const word = (name: string): string => {
      const part = isRecord(value) ? value[name] : undefined;
      return typeof part === 'string' ? part.trim() : '';
    };
    const id = word('id');
    if (id === '') throw new Error(FORM);
    if (all.some((one) => one.id === id))
      throw new Error(
        `The answers have the conversation ${id} twice, so nobody can tell which answer is the right one.`,
      );
    all.push({
      id,
      answer: word('answer'),
      solved:
        (isRecord(value) && value.solved === true) ||
        ['true', 'yes'].includes(word('solved').toLowerCase()),
    });
  }
  return all;
}

/** The answers without the rest, for a rehearsal. */
export function answersText(answers: string): string {
  try {
    const all = answersIn(answers).map((one) => one.answer);
    return all.filter((one) => one !== '').join('\n\n');
  } catch {
    return answers;
  }
}

/** The values of a step that waited (`values_of`). */
export function reviewVars(id: string, about: unknown): Record<string, string> {
  if (!isRecord(about) || about.op !== 'waitReview' || !isRecord(about.review)) return {};
  const vars: Record<string, string> = {};
  for (const name of REVIEW_VALUES) {
    const value = about.review[name];
    if (value !== undefined)
      vars[`node.${id}.${name}`] =
        typeof value === 'string' ? value : JSON.stringify(value);
  }
  return vars;
}

/** What a sample in a dry run says about the review (`note_sample`). */
export function sampleReviewed(
  node: Pick<WorkflowNode, 'type' | 'config'>,
  text: string,
): Record<string, unknown> {
  if (!waitsForReview(node)) return {};
  const sample = parsed(text);
  const said = isRecord(sample) ? sample : {};
  const list = Array.isArray(sample) ? sample : said.conversations;
  const conversations: unknown[] = Array.isArray(list) ? list : [];
  const open =
    typeof said.open === 'number' && Number.isInteger(said.open) && said.open >= 0
      ? said.open
      : conversations.length;
  const decision =
    typeof said.decision === 'string' ? said.decision : open > 0 ? 'commented' : 'none';
  return { op: 'waitReview', review: { decision, open, conversations } };
}

/** The conversations of the browser preview. */
export const MOCK_CONVERSATIONS: readonly Conversation[] = [
  {
    id: 'example-1',
    file: 'src/cart.ts',
    line: 12,
    who: 'coderabbitai',
    text: 'Orders of exactly 100 do not get free shipping here.',
    link: '',
  },
  {
    id: 'example-2',
    file: 'src/cart.ts',
    line: 40,
    who: 'coderabbitai',
    text: 'This name does not say what the number is.',
    link: '',
  },
];

/** The answers as the values that an approval shows (`with_places`). */
export function answerFields(
  answers: string,
  markSolved: boolean,
): { name: string; value: string }[] {
  return answersIn(answers).flatMap(({ id, answer, solved }) => {
    const about = MOCK_CONVERSATIONS.find((one) => one.id === id);
    if (about === undefined) throw unknownConversation(id);
    const end = markSolved && solved ? ', then marked as solved' : '';
    const name = `${placeOf(about)} (${about.who})${end}`;
    return answer === '' ? [] : [{ name, value: answer }];
  });
}

const unknownConversation = (id: string): Error =>
  new Error(
    `The pull request has no conversation with the id ${id}, so nothing was written. Use the ids that the step before gave.`,
  );

export type ReviewOp = Extract<
  GitHubOp,
  { op: 'pushBranch' | 'askReview' | 'waitReview' | 'answerConversations' }
>;

export const isReviewOp = (op: GitHubOp | undefined): op is ReviewOp =>
  ['pushBranch', 'askReview', 'waitReview', 'answerConversations'].includes(op?.op ?? '');

/** The step with its texts filled in, and with the words that a person changed in
 * an approval (`with_words`). */
export function withReviewWords(
  op: ReviewOp,
  filled: (text: string) => string,
  said: Pick<PlannedAction, 'content' | 'fields'> | null,
): ReviewOp {
  if (op.op === 'askReview')
    return { ...op, reviewers: said?.content ?? filled(op.reviewers) };
  if (op.op === 'waitReview') return { ...op, reviewer: filled(op.reviewer ?? '') };
  if (op.op !== 'answerConversations') return op;
  const answers = filled(op.answers);
  if (said === null) return { ...op, answers };
  const words = (said.fields ?? []).map((one) => one.value);
  const all = answersIn(answers).map((one) =>
    one.answer === '' ? one : { ...one, answer: words.shift() ?? one.answer },
  );
  return { ...op, answers: JSON.stringify(all) };
}

/** What such a step gives in the browser preview. Its texts are filled in. */
export function mockReviewStep(
  op: ReviewOp,
  rehearsal: boolean,
): { text: string; about?: Record<string, unknown> } {
  switch (op.op) {
    case 'pushBranch':
      return { text: 'The branch was pushed (browser mock, nothing left this page).' };
    case 'askReview':
      return {
        text: `Asked for a review: ${namesIn(op.reviewers).join(', ')} (browser mock, nobody was asked).`,
      };
    case 'waitReview': {
      const decision: Decision = rehearsal ? 'notYet' : 'commented';
      const open = MOCK_CONVERSATIONS.length;
      const all = MOCK_CONVERSATIONS.map(
        (one) => `${placeOf(one)} (${one.who}):\n${one.text}\nid: ${one.id}`,
      );
      return {
        text: [
          `${String(open)} open conversations (browser mock, no pull request was read).`,
          ...all,
        ].join('\n\n'),
        about: {
          op: 'waitReview',
          review: { decision, open, conversations: MOCK_CONVERSATIONS },
        },
      };
    }
    case 'answerConversations': {
      const all = answersIn(op.answers);
      const odd = all.find(
        ({ id }) => !MOCK_CONVERSATIONS.some((conversation) => conversation.id === id),
      );
      if (odd !== undefined) throw unknownConversation(odd.id);
      const written = all.filter((one) => one.answer !== '');
      const solved = written.filter((one) => op.markSolved === true && one.solved);
      return {
        text: `${String(written.length)} answered, ${String(solved.length)} marked as solved (browser mock, nothing was written).`,
      };
    }
  }
}
