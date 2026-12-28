/**
 * What a person corrected in a run, and the checks that could come from it
 * (v1.2.0). Nothing here changes a workflow. The person chooses "Just this
 * time" or makes a check of it (`checks.ts`).
 */
import { referencedVariables, stepOfResult } from './agents';
import { wholeTask } from './ai-rules';
import {
  allOf,
  anyOf,
  brokenChecks,
  countWords,
  MAX_SAYS,
  type Check,
  type CheckTest,
} from './checks';
import { checkClaims, findClaims, VERDICTS, type Never } from './claims';
import { exactIn, wordsOf } from './exact';
import type { RunFeedback } from './feedback';
import { templatesOf, variablesIn } from './outside';
import type { RecordEntry } from './record-review';
import { isRecord, resultMetadata } from './run-controls';
import { stepValues } from './step-values';
import { doubtsOf, type Doubt } from './theirs';
import type { StoredNodeResult, Workflow, WorkflowNode } from './workflow';

export interface Correction {
  /** Names it in its run. */
  key: string;
  /** The AI step that wrote the words. */
  nodeId: string;
  /** What happened, as a sentence. */
  about: string;
  /** What the AI wrote, and what the person made of it. */
  before: string;
  after: string;
  /** What the person said about it. */
  note: string;
  /** Nothing says which of these steps wrote the words, so the person chooses. */
  mayBe?: Pick<Correction, 'nodeId' | 'before' | 'after'>[];
}

/** The texts of a run. */
export type Values = Readonly<Record<string, string>>;

/** What came into a run, and what its steps gave. */
export const valuesOfRun = (
  inputs: Values | undefined,
  rows: readonly StoredNodeResult[],
): Values =>
  Object.fromEntries([
    ...Object.entries(inputs ?? {}).map(([name, value]) => [`input.${name}`, value]),
    ...rows
      .filter(({ status }) => status === 'succeeded')
      .map(({ nodeId, stdout }) => [`node.${nodeId}.output`, stdout]),
  ]) as Values;

const outputOf = (rows: readonly StoredNodeResult[], nodeId: string): string =>
  [...rows]
    .reverse()
    .find((row) => row.nodeId === nodeId && row.status === 'succeeded')
    ?.stdout.trim() ?? '';

/** Those of these steps that are an AI, in the order of the workflow. */
const agentsAmong = (workflow: Workflow, ids: readonly string[]): string[] =>
  workflow.nodes
    .filter(({ id, type }) => type === 'agent' && ids.includes(id))
    .map(({ id }) => id);

/** The AI steps before a step, those that are the nearest first. */
function aisBefore(workflow: Workflow, nodeId: string): string[][] {
  const found: string[][] = [];
  const seen = new Set([nodeId]);
  let edge = [nodeId];
  while (edge.length > 0) {
    const before = workflow.edges
      .filter(({ source, target }) => edge.includes(target) && !seen.has(source))
      .map(({ source }) => source);
    edge = [...new Set(before)];
    edge.forEach((id) => seen.add(id));
    const ais = agentsAmong(workflow, edge);
    if (ais.length > 0) found.push(ais);
  }
  return found;
}

/** The AI steps whose words a step passes on, as its texts name them. */
function passedOnBy(workflow: Workflow, nodeId: string): string[] {
  const found = new Set<string>();
  const seen = new Set([nodeId]);
  const next = [nodeId];
  for (let id = next.shift(); id !== undefined; id = next.shift()) {
    const node = workflow.nodes.find((one) => one.id === id);
    if (node === undefined) continue;
    for (const name of variablesIn(templatesOf(node))) {
      const step = stepOfResult(name);
      if (step === null || seen.has(step)) continue;
      seen.add(step);
      if (agentsAmong(workflow, [step]).length > 0) found.add(step);
      else next.push(step);
    }
  }
  return agentsAmong(workflow, [...found]);
}

/** The words of a text, also of one inside JSON. */
const evenly = (text: string): string =>
  ` ${wordsIn(text.replace(/\\[nrt]/g, ' ').replace(/\\"/g, '"')).join(' ')} `;

/** Words around a change that tell where it is, how many of them say it for sure,
 * and changes that are looked at. */
const NEAR = 5;
const SURE = 3;
const MOST_CHANGES = 60;

/** The steps that wrote the changed words. The words around them count too, because
 * a short word stands in many texts. */
function changedBy(
  texts: ReadonlyMap<string, string>,
  before: string,
  after: string,
): Set<string> {
  const words = wordsIn(before);
  const found = new Set<string>();
  for (const { gone, at } of changes(before, after).slice(0, MOST_CHANGES)) {
    const end = at + wordsIn(gone).length;
    const fits = (text: string): number => {
      let best = 0;
      for (let left = 0; left <= Math.min(NEAR, at); left++)
        for (let right = 0; right <= Math.min(NEAR, words.length - end); right++) {
          const size = left + right + (end - at);
          const part = ` ${words.slice(at - left, end + right).join(' ')} `;
          // One word alone can stand in many texts, unless it is all that there is.
          const isSure = size >= SURE || part === text;
          if (size > best && isSure && text.includes(part)) best = size;
        }
      return best;
    };
    const all = [...texts].map(([id, text]) => ({ id, size: fits(text) }));
    const most = Math.max(0, ...all.map(({ size }) => size));
    for (const { id, size } of all) if (most > 0 && size === most) found.add(id);
    if (most > 0 || gone === '') continue;
    // A change that goes over the end of what one step wrote.
    const some = wordsIn(gone);
    const parts = some.slice(SURE - 1).map((_, i) => some.slice(i, i + SURE).join(' '));
    for (const [id, text] of texts)
      if (parts.some((part) => text.includes(` ${part} `))) found.add(id);
  }
  return found;
}

/**
 * The AI steps that can have written the words that a step got. One is sure. With
 * several, nothing says which one it was, so only the person can tell.
 */
export function writersOf(
  workflow: Workflow,
  nodeId: string,
  rows: readonly StoredNodeResult[],
  before = '',
  after = '',
): string[] {
  if (agentsAmong(workflow, [nodeId]).length > 0) return [nodeId];
  const near = aisBefore(workflow, nodeId);
  const named = passedOnBy(workflow, nodeId);
  if (named.length === 1) return named;
  const words = evenly(before);
  const among = (ids: readonly string[]): string[] => {
    const texts = new Map(
      ids
        .map((id) => [id, evenly(outputOf(rows, id))] as const)
        .filter(([, text]) => text.trim() !== ''),
    );
    if (before.trim() === '') return [];
    if (after.trim() !== '' && after !== before) {
      const found = changedBy(texts, before, after);
      if (found.size > 0) return ids.filter((id) => found.has(id));
    }
    const whole = [...texts].filter(([, text]) => words.includes(text));
    return whole
      .filter(
        ([id, text]) =>
          !whole.some(
            ([other, more]) => other !== id && more !== text && more.includes(text),
          ),
      )
      .map(([id]) => id);
  };
  const sure = among(named);
  if (sure.length > 0) return sure;
  // Of two that follow each other, the later one wrote it last.
  for (const ids of near) {
    const found = among(ids);
    if (found.length > 0) return found;
  }
  return named.length > 0 ? named : (near[0] ?? []);
}

export const writerOf = (
  workflow: Workflow,
  nodeId: string,
  rows: readonly StoredNodeResult[],
  words = '',
): string | null => writersOf(workflow, nodeId, rows, words)[0] ?? null;

/** The part of a text that one step wrote, before and after the person changed it. */
function partOf(output: string, before: string, after: string): [string, string] {
  const at = output === '' ? -1 : before.indexOf(output);
  if (at < 0) return [before, after];
  const [start, end] = [before.slice(0, at), before.slice(at + output.length)];
  const isWhole = after.length >= start.length + end.length;
  if (after.trim() !== '' && !(isWhole && after.startsWith(start) && after.endsWith(end)))
    return [before, after];
  return [
    output,
    after.trim() === '' ? after : after.slice(start.length, after.length - end.length),
  ];
}

type About = Pick<Correction, 'nodeId' | 'before' | 'after'>;

/** Each step that can have written the words of a step, with its own part. */
const stepsBehind = (
  workflow: Workflow,
  nodeId: string,
  rows: readonly StoredNodeResult[],
  before: string,
  after: string,
): About[] =>
  writersOf(workflow, nodeId, rows, before, after).map((id) => {
    const [then, now] = partOf(outputOf(rows, id), before, after);
    return { nodeId: id, before: then, after: now };
  });

/** The step that a correction is about. With several, the person says which one. */
function oneOf(found: readonly About[]): (About & Pick<Correction, 'mayBe'>) | null {
  const ids = found.map(({ nodeId }) => nodeId);
  const all = found.filter(({ nodeId }, at) => ids.indexOf(nodeId) === at);
  const [first] = all;
  if (first === undefined) return null;
  return all.length === 1 ? first : { ...first, mayBe: all };
}

/** What a person corrected in this run, the newest last. */
export function correctionsIn(
  workflow: Workflow,
  rows: readonly StoredNodeResult[],
  feedback: readonly RunFeedback[] = [],
): Correction[] {
  const found: Correction[] = [];
  for (const row of rows) {
    // A sample or a rehearsal says nothing about the work.
    const about = resultMetadata(row);
    if (about.simulated === true || isRecord(about.rehearsed)) continue;
    const exact = exactIn(row);
    if (row.status === 'approved')
      for (const action of exact?.actions ?? []) {
        if (action.edited !== true || action.before === undefined) continue;
        const after = wordsOf(action);
        const steps = oneOf(
          stepsBehind(workflow, action.nodeId, rows, action.before, after),
        );
        if (steps === null || after === action.before) continue;
        found.push({
          key: `${String(row.id)}/${action.nodeId}`,
          ...steps,
          about: 'You changed the words before they went out.',
          note: row.stdout.trim(),
        });
      }
    if (row.status === 'rejected' && row.stdout.trim() !== '') {
      // Each action knows its own step. What the question itself names can be
      // the words of another one.
      const behind = (exact?.actions ?? []).flatMap((action) =>
        stepsBehind(workflow, action.nodeId, rows, wordsOf(action), ''),
      );
      const steps = oneOf(
        behind.length > 0 ? behind : stepsBehind(workflow, row.nodeId, rows, '', ''),
      );
      if (steps === null) continue;
      const wrote = (one: About): string =>
        one.before === '' ? outputOf(rows, one.nodeId) : one.before;
      found.push({
        key: String(row.id),
        ...steps,
        before: wrote(steps),
        ...(steps.mayBe !== undefined && {
          mayBe: steps.mayBe.map((one) => ({ ...one, before: wrote(one) })),
        }),
        about: 'You said no to this result.',
        note: row.stdout.trim(),
      });
    }
  }
  for (const item of feedback) {
    if (['pending', 'checking', 'correcting'].includes(item.status)) continue;
    const wrote = rows.find((row) => row.id === item.resultId);
    const all = writersOf(workflow, item.nodeId, rows, wrote?.stdout).map((nodeId) => {
      const answers = rows.filter(
        (row) => row.nodeId === nodeId && row.status === 'succeeded',
      );
      const last = answers[answers.length - 1];
      return {
        nodeId,
        before: wrote?.nodeId === nodeId ? wrote.stdout : '',
        after:
          last !== undefined && wrote !== undefined && last.id > wrote.id
            ? last.stdout
            : '',
      };
    });
    const [first] = all;
    if (first === undefined || item.text.trim() === '') continue;
    found.push({
      key: `feedback/${String(item.id)}`,
      ...first,
      ...(all.length > 1 && { mayBe: all }),
      about: 'You asked for a correction.',
      note: item.text.trim(),
    });
  }
  return found;
}

/**
 * What a person typed into an entry for a table, when an AI read it. Null when
 * no AI did, or when nothing was changed.
 */
export function correctedEntry(
  workflow: Workflow,
  rows: readonly StoredNodeResult[],
  entry: Pick<RecordEntry, 'id' | 'nodeId' | 'values'>,
  typed: Readonly<Record<string, string>>,
): Correction | null {
  const steps = oneOf(stepsBehind(workflow, entry.nodeId, rows, '', ''));
  const changes = entry.values.flatMap(({ field, text }) => {
    const now = typed[field]?.trim();
    if (now === undefined || now === text.trim()) return [];
    return text.trim() === ''
      ? `“${field}” was missing, and it was “${now}”.`
      : `“${field}” was “${text.trim()}”, and “${now}” is right.`;
  });
  if (steps === null || changes.length === 0) return null;
  return {
    key: `entry/${String(entry.id)}`,
    ...steps,
    about: 'You corrected an entry.',
    note: `Read each value with care. In an earlier entry ${changes.join(' ')}`,
  };
}

// -- Proposals ---------------------------------------------------------------

const PROMISES: Record<Exclude<Never, 'words'>, [asked: string, never: string]> = {
  discount: ['Do not offer a discount that is not confirmed.', 'Never offer a discount.'],
  free: [
    'Do not offer anything for free that is not confirmed.',
    'Never offer anything for free.',
  ],
  refund: ['Do not promise a refund that is not confirmed.', 'Never promise a refund.'],
  guarantee: [
    'Do not guarantee anything that is not confirmed.',
    'Never guarantee anything.',
  ],
  availability: [
    'Do not say that something is available when that is not confirmed.',
    'Never say that something is available.',
  ],
  price: ['Name only prices that are confirmed.', 'Never name a price.'],
  date: ['Name only dates that are confirmed.', 'Never name a date.'],
  time: ['Name only times that are confirmed.', 'Never name a time.'],
};
/** What the person can choose, in the order that it is looked for. */
export const PROMISE_KINDS = Object.keys(PROMISES) as Exclude<Never, 'words'>[];

/**
 * The texts of a step that can confirm something. What the other side may have
 * written is left out (`theirs.ts`), and another AI is no witness.
 */
export function witnesses(
  workflow: Workflow,
  node: WorkflowNode,
  values: Values = {},
): string[] {
  const doubts = doubtsOf(workflow, node, values);
  const kinds = new Map(workflow.nodes.map(({ id, type }) => [id, type]));
  const names = [
    ...referencedVariables(wholeTask(workflow.defaults, node)),
    ...(node.config.contextRefs ?? []).map((id) => `node.${id}.output`),
  ];
  return [...new Set(names)]
    .filter((name) => {
      const step = /^node\.([^.]+)\./.exec(name)?.[1];
      return step === undefined
        ? name.startsWith('input.')
        : kinds.has(step) && kinds.get(step) !== 'agent';
    })
    .map((name) => `{{${name}}}`)
    .filter((template) => doubts(template) === null);
}

/** A text that a step can name as a proof. `doubt`: somebody else may have written
 * it, so only the person can choose it. */
export interface Witness {
  value: string;
  label: string;
  doubt?: Doubt;
}

/** Everything that a step can name as a proof: what came in, and what ran before. */
export function possibleWitnesses(
  workflow: Workflow,
  nodeId: string,
  values: Values = {},
): Witness[] {
  const node = workflow.nodes.find(({ id }) => id === nodeId);
  if (node === undefined) return [];
  const doubts = doubtsOf(workflow, node, values);
  const kinds = new Map(workflow.nodes.map(({ id, type }) => [id, type]));
  const before = new Set<string>();
  let edge = [nodeId];
  while (edge.length > 0) {
    edge = workflow.edges
      .filter(({ source, target }) => edge.includes(target) && !before.has(source))
      .map(({ source }) => source);
    edge.forEach((id) => before.add(id));
  }
  return stepValues(workflow, nodeId).flatMap(({ value, label }) => {
    const doubt = doubts(value);
    if (doubt === 'mail') return [];
    const step = /^\{\{node\.([^.}]+)\./.exec(value)?.[1];
    const isThere =
      step === undefined
        ? value.startsWith('{{input.')
        : step !== nodeId && before.has(step) && kinds.get(step) !== 'agent';
    return isThere ? { value, label, ...(doubt !== null && { doubt }) } : [];
  });
}

/** Why a text is not chosen as a proof, or what to know when it is. */
export const LEFT_OUT: Record<Doubt, string> = {
  mail: 'It confirms nothing, because anybody can write a mail.',
  passed: 'It confirms nothing, because it comes from a mail, or a mail chose it.',
  said: 'It was left out, because the customer wrote it.',
  written: 'It was left out, because it is written like a mail of somebody else.',
  answered: 'It was left out, because this step answers it.',
  named: 'It was left out, because its name says that somebody else wrote it.',
  outside: 'It was left out, because it comes from outside.',
  which:
    'It was left out, because this step answers somebody, and nothing says which text is theirs.',
};
/** Nobody can choose these: the sender would confirm a promise to themselves. */
export const isFromMail = (doubt: Doubt | null | undefined): boolean =>
  doubt === 'mail' || doubt === 'passed';
export const MAY_BE_THEIRS =
  'Somebody else may have written this. The words of the one who asks cannot prove a promise to them. Take it out, unless the words are yours.';

/** What to know about the proofs of a saved check, or null when they are fine. */
export function aboutProofs(
  check: Check,
  workflow: Workflow,
  node: WorkflowNode,
  values: Values = {},
): string | null {
  const { test } = check;
  if (test.kind !== 'promise' || test.confirmedBy === undefined) return null;
  const doubts = doubtsOf(workflow, node, values);
  const namesOf = (isMeant: (doubt: Doubt) => boolean): string[] =>
    valueNames(
      workflow,
      node.id,
      test.confirmedBy?.filter((template) => {
        const doubt = doubts(template);
        return doubt !== null && isMeant(doubt);
      }) ?? [],
    ).map((name) => `“${name}”`);
  const sure = namesOf(isFromMail);
  if (sure.length === 1)
    return `${sure[0] ?? ''} comes from a mail, or a mail chose it, so it confirms nothing. Change the check.`;
  if (sure.length > 1)
    return `These texts come from a mail, or a mail chose them, so they confirm nothing: ${sure.join(', ')}. Change the check.`;
  const names = namesOf(() => true);
  if (names.length === 0) return null;
  return names.length === 1
    ? `Somebody else may have written ${names[0] ?? ''}. The words of the one who asks cannot prove a promise to them. Change the check, unless the words are yours.`
    : `Somebody else may have written these texts: ${names.join(', ')}. The words of the one who asks cannot prove a promise to them. Change the check, unless the words are yours.`;
}

/** What an answer promises, as the words that say so. */
function promises(text: string, never: Never): string[] {
  const { broken = [] } = checkClaims({
    text,
    sources: [],
    rules: [{ says: never, never }],
    pass: [...VERDICTS],
  });
  return broken.map(({ words }) => words);
}

const MOST_COMPARED = 1500;
const wordsIn = (text: string): string[] =>
  text.split(/\s+/).filter((word) => word !== '');

interface Difference {
  gone: string;
  came: string;
  /** The words that came are at the end of the text. */
  last: boolean;
}

/** The places where the words differ, from the first to the last. `at`: how many
 * words of the first text stand before it. */
function changes(before: string, after: string): (Difference & { at: number })[] {
  const [a, b] = [wordsIn(before), wordsIn(after)];
  if (a.length > MOST_COMPARED || b.length > MOST_COMPARED) return [];
  // The length of the longest common part from each place on.
  const width = b.length + 1;
  const same = new Uint16Array((a.length + 1) * width);
  const at = (i: number, j: number): number => same[i * width + j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      same[i * width + j] =
        a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  const found: (Difference & { at: number })[] = [];
  let [i, j] = [0, 0];
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    const [fromI, fromJ] = [i, j];
    while (
      (i < a.length || j < b.length) &&
      !(i < a.length && j < b.length && a[i] === b[j])
    )
      if (j >= b.length || (i < a.length && at(i + 1, j) >= at(i, j + 1))) i++;
      else j++;
    found.push({
      gone: a.slice(fromI, i).join(' '),
      came: b.slice(fromJ, j).join(' '),
      at: fromI,
      last: j === b.length,
    });
  }
  return found;
}

export const differences = (before: string, after: string): Difference[] =>
  changes(before, after).map(({ at: _at, ...one }) => one);

const bare = (text: string): string =>
  text.replace(/^[\s.,;:!?…"“”„'()[\]*_#>-]+|[\s.,;:!?…"“”„'()[\]*_#>-]+$/g, '');
const EMOJI = /\p{Extended_Pictographic}/gu;
/** Words that only belong to this one case, such as a name or an amount. */
const isOfThisCase = (words: string, note: string): boolean =>
  /\p{N}/u.test(words) || (note === '' && wordsIn(words).some(looksLikeName));
const looksLikeName = (word: string, at: number): boolean =>
  at > 0 && /^\p{Lu}\p{Ll}/u.test(word);

const MOST_WORDS_OF_A_RULE = 8;
export const MOST_PROPOSALS = 4;

/** The texts in quotes: “cheap”, "cheap", «cheap», „cheap“ */
const quoted = (text: string): string[] =>
  [...text.matchAll(/["“”„«]\s*([^"“”„«»]{2,80}?)\s*["“”»]/g)].map(
    ([, words = '']) => words,
  );

/**
 * The checks that this correction could mean, the likeliest first. Each one
 * would have stopped what the AI wrote, and none stops the words of the person.
 */
export function proposeChecks(
  { before, after, note }: Pick<Correction, 'before' | 'after' | 'note'>,
  node: WorkflowNode,
  workflow: Workflow,
  values: Values = {},
): Check[] {
  const found: Check[] = [];
  const says = (rule: string): string => (note === '' ? rule : shorten(note));
  const propose = (rule: string, test: CheckTest): void => {
    if (!found.some((one) => JSON.stringify(one.test) === JSON.stringify(test)))
      found.push({ says: rule, test });
  };
  const changed = after.trim() !== '';
  const confirmedBy = witnesses(workflow, node, values);
  if (before.trim() !== '')
    for (const never of PROMISE_KINDS) {
      const then = promises(before, never);
      const now = new Set(changed ? promises(after, never) : []);
      const gone = then.filter((words) => !now.has(words));
      if (gone.length === 0) continue;
      // Without other words, only the note can say that this was the reason.
      if (!changed && !isNamed(note, never, gone)) continue;
      const [rule, always] = PROMISES[never];
      propose(confirmedBy.length > 0 ? rule : always, {
        kind: 'promise',
        never,
        ...(confirmedBy.length > 0 && { confirmedBy }),
      });
    }
  for (const words of quoted(note))
    if (before.toLowerCase().includes(words.toLowerCase()) && !after.includes(words))
      propose(says(`Do not write “${words}”.`), { kind: 'without', words: [words] });
  if (changed) {
    if (before.includes('!') && !after.includes('!'))
      propose('Do not use exclamation marks.', { kind: 'without', words: ['!'] });
    const signs = [...new Set(before.match(EMOJI) ?? [])];
    if (signs.length > 0 && (after.match(EMOJI) ?? []).length === 0)
      propose('Do not use emojis.', { kind: 'without', words: signs.slice(0, 20) });
    const [hello, better] = [firstWord(before), firstWord(after)];
    if (hello !== better && better !== '' && !isOfThisCase(better, note))
      propose(`Start with “${better}”.`, { kind: 'starts', words: [better] });
    const [end, close] = [lastLine(before), lastLine(after)];
    if (end !== close && close !== '' && wordsIn(close).length <= MOST_WORDS_OF_A_RULE)
      propose(`End with “${close}”.`, { kind: 'ends', words: [close] });
    for (const { gone, came, last } of differences(before, after)) {
      const [out, put] = [bare(gone), bare(came)];
      const short = (text: string): boolean =>
        text !== '' && wordsIn(text).length <= MOST_WORDS_OF_A_RULE;
      if (short(out) && !isOfThisCase(out, note) && findClaims(out).length === 0)
        propose(
          says(
            short(put) ? `Write “${put}” and not “${out}”.` : `Do not write “${out}”.`,
          ),
          { kind: 'without', words: [out] },
        );
      else if (out === '' && short(put) && !last && !isOfThisCase(put, note))
        propose(says(`Always write “${put}”.`), { kind: 'with', words: [put] });
    }
    const [long, now] = [countWords(before), countWords(after)];
    if (long >= 20 && now > 0 && now <= long * 0.7) {
      const most = Math.min(Math.ceil((now * 1.2) / 10) * 10, long - 1);
      propose(`Write at most ${String(most)} words.`, { kind: 'atMost', count: most });
    }
  }
  const given = { vars: {}, used: [] };
  const fits = found.filter(
    (check) =>
      (before.trim() === '' || brokenChecks([check], before, given).length > 0) &&
      (!changed || brokenChecks([check], after, given).length === 0),
  );
  if (note !== '') {
    const told: Check = { says: shorten(note), test: { kind: 'told' } };
    // What a rule can test already says the same.
    const same = fits.some((check) => check.says === told.says);
    return [...fits.slice(0, MOST_PROPOSALS - 1), ...(same ? [] : [told])];
  }
  return fits.slice(0, MOST_PROPOSALS);
}

const shorten = (text: string): string =>
  Array.from(text.replace(/\s+/g, ' ').trim()).slice(0, MAX_SAYS).join('');
const firstWord = (text: string): string => bare(wordsIn(text)[0] ?? '');
const lastLine = (text: string): string => {
  const lines = text
    .trim()
    .split('\n')
    .filter((line) => line.trim() !== '');
  return lines.length < 2 ? '' : (lines[lines.length - 1] ?? '').trim();
};

/** Words that name a kind of promise in the languages of the app. */
const NAMES: Record<Exclude<Never, 'words'>, RegExp> = {
  discount:
    /discount|rebate|reduc|remise|rabais|réduc|korting|rabatt|nachlass|descuento|rebaja|%/i,
  free: /free|gratuit|offert|gratis|kostenlos/i,
  refund: /refund|rembours|terugbetal|erstatt|reembols|devoluci/i,
  guarantee: /guarant|promis|garant|belof|versprech|promes|promet/i,
  availability: /availab|disponib|beschikbaar|verfügbar|libre|vrij|frei/i,
  price:
    /price|cost|amount|prix|coût|montant|prijs|bedrag|preis|betrag|precio|importe|[€$£]/i,
  date: /date|\bday|jour|datum|\btag|\bdag|fecha|día/i,
  time: /\btime|hour|heure|\btijd|\buur|uhrzeit|\buhr|\bhora/i,
};
const isNamed = (
  note: string,
  never: Exclude<Never, 'words'>,
  words: readonly string[],
): boolean =>
  NAMES[never].test(note) ||
  words.some((one) => note.toLowerCase().includes(one.toLowerCase()));

// -- In words ----------------------------------------------------------------

export const NEVER_WORDS: Record<Exclude<Never, 'words'>, string> = {
  discount: 'Discounts',
  free: 'Something for free',
  refund: 'Refunds',
  guarantee: 'Guarantees',
  availability: 'That something is available',
  price: 'Prices',
  date: 'Dates',
  time: 'Times',
};

/** “Booking” for `{{node.booking.output}}`. */
export function valueNames(
  workflow: Workflow,
  nodeId: string,
  templates: readonly string[],
): string[] {
  const values = stepValues(workflow, nodeId);
  return templates.map((template) => {
    const label = values.find(({ value }) => value === template)?.label ?? template;
    return label.replace(/^(?:Input|Result): /, '');
  });
}

/** How Orchevia tests a check, as one or two sentences. */
export function howTested(check: Check, workflow: Workflow, nodeId: string): string {
  const { test } = check;
  const words = 'words' in test ? anyOf(test.words) : '';
  switch (test.kind) {
    case 'told':
      return 'The AI is told this each time. Orchevia cannot test it by itself.';
    case 'without':
      return `Orchevia tests that the answer does not have ${words}.`;
    case 'with':
      return `Orchevia tests that the answer has ${allOf(test.words)}.`;
    case 'atMost':
      return `Orchevia tests that the answer has at most ${String(test.count)} words.`;
    case 'starts':
      return `Orchevia tests that the answer starts with ${words}.`;
    case 'ends':
      return `Orchevia tests that the answer ends with ${words}.`;
    case 'promise': {
      const what = test.never === 'words' ? '' : NEVER_WORDS[test.never];
      const names = valueNames(workflow, nodeId, test.confirmedBy ?? []);
      return names.length === 0
        ? `Orchevia looks for this in the answer: ${what}. It never lets it through.`
        : `Orchevia looks for this in the answer: ${what}. It lets it through only when one of these confirms it: ${names.join(', ')}.`;
    }
  }
}
