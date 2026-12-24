/**
 * What a person corrected in a run, and the checks that could come from it
 * (v1.2.0). Nothing here changes a workflow. The person chooses "Just this
 * time" or makes a check of it (`checks.ts`).
 */
import { referencedVariables } from './agents';
import {
  anyOf,
  brokenChecks,
  countWords,
  MAX_SAYS,
  type Check,
  type CheckTest,
} from './checks';
import { checkClaims, findClaims, VERDICTS, type Never } from './claims';
import { exactIn, wordsOf } from './exact';
import { isMail } from './fact-check';
import type { RunFeedback } from './feedback';
import { keepsRecords } from './file-step';
import type { RecordEntry } from './record-review';
import { isRecord, resultMetadata } from './run-controls';
import { stepLabel } from './run-report';
import { stepValues } from './step-values';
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
}

const outputOf = (rows: readonly StoredNodeResult[], nodeId: string): string =>
  [...rows]
    .reverse()
    .find((row) => row.nodeId === nodeId && row.status === 'succeeded')
    ?.stdout.trim() ?? '';

/**
 * The AI step that wrote the words that a step got: the nearest one before it.
 * One whose answer has these words goes first.
 */
export function writerOf(
  workflow: Workflow,
  nodeId: string,
  rows: readonly StoredNodeResult[],
  words = '',
): string | null {
  const byId = new Map(workflow.nodes.map((node) => [node.id, node]));
  if (byId.get(nodeId)?.type === 'agent') return nodeId;
  const found: string[] = [];
  const seen = new Set([nodeId]);
  let edge = [nodeId];
  while (edge.length > 0) {
    const before = workflow.edges
      .filter(({ source, target }) => edge.includes(target) && !seen.has(source))
      .map(({ source }) => source);
    edge = [...new Set(before)];
    for (const id of edge) {
      seen.add(id);
      if (byId.get(id)?.type === 'agent') found.push(id);
    }
  }
  const has = (id: string): boolean => {
    const output = outputOf(rows, id);
    return output !== '' && words.trim() !== '' && words.includes(output);
  };
  return found.find(has) ?? found[0] ?? null;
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
        const nodeId = writerOf(workflow, action.nodeId, rows, action.before);
        if (nodeId === null || after === action.before) continue;
        found.push({
          key: `${String(row.id)}/${action.nodeId}`,
          nodeId,
          about: 'You changed the words before they went out.',
          before: action.before,
          after,
          note: row.stdout.trim(),
        });
      }
    if (row.status === 'rejected' && row.stdout.trim() !== '') {
      const shown = (exact?.actions ?? []).map(wordsOf).join('\n\n');
      const nodeId = writerOf(workflow, row.nodeId, rows, shown);
      if (nodeId === null) continue;
      found.push({
        key: String(row.id),
        nodeId,
        about: 'You said no to this result.',
        before: shown === '' ? outputOf(rows, nodeId) : shown,
        after: '',
        note: row.stdout.trim(),
      });
    }
  }
  for (const item of feedback) {
    if (['pending', 'checking', 'correcting'].includes(item.status)) continue;
    const nodeId = writerOf(workflow, item.nodeId, rows);
    if (nodeId === null || item.text.trim() === '') continue;
    const wrote = rows.find((row) => row.id === item.resultId);
    const answers = rows.filter(
      (row) => row.nodeId === nodeId && row.status === 'succeeded',
    );
    const last = answers[answers.length - 1];
    found.push({
      key: `feedback/${String(item.id)}`,
      nodeId,
      about: 'You asked for a correction.',
      before: wrote?.nodeId === nodeId ? wrote.stdout : '',
      after:
        last !== undefined && wrote !== undefined && last.id > wrote.id
          ? last.stdout
          : '',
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
  entry: Pick<RecordEntry, 'id' | 'step' | 'values'>,
  typed: Readonly<Record<string, string>>,
): Correction | null {
  const tables = workflow.nodes.filter((node) => keepsRecords(node));
  const table =
    tables.find((node) => stepLabel(node.id, node.label) === entry.step) ?? tables[0];
  const nodeId = table === undefined ? null : writerOf(workflow, table.id, rows);
  const changes = entry.values.flatMap(({ field, text }) => {
    const now = typed[field]?.trim();
    if (now === undefined || now === text.trim()) return [];
    return text.trim() === ''
      ? `“${field}” was missing, and it was “${now}”.`
      : `“${field}” was “${text.trim()}”, and “${now}” is right.`;
  });
  if (nodeId === null || changes.length === 0) return null;
  return {
    key: `entry/${String(entry.id)}`,
    nodeId,
    about: 'You corrected an entry.',
    before: '',
    after: '',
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
 * The texts of a step that can confirm something. Anybody can write a mail, and
 * another AI is no witness.
 */
export function witnesses(workflow: Workflow, node: WorkflowNode): string[] {
  const kinds = new Map(workflow.nodes.map(({ id, type }) => [id, type]));
  const names = [
    ...referencedVariables(node.config.prompt ?? ''),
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
    .filter((template) => !isMail(template));
}

/** Everything that a step can name as a proof: what came in, and what ran before. */
export function possibleWitnesses(
  workflow: Workflow,
  nodeId: string,
): { value: string; label: string }[] {
  const kinds = new Map(workflow.nodes.map(({ id, type }) => [id, type]));
  const before = new Set<string>();
  let edge = [nodeId];
  while (edge.length > 0) {
    edge = workflow.edges
      .filter(({ source, target }) => edge.includes(target) && !before.has(source))
      .map(({ source }) => source);
    edge.forEach((id) => before.add(id));
  }
  return stepValues(workflow, nodeId).filter(({ value }) => {
    if (isMail(value)) return false;
    const step = /^\{\{node\.([^.}]+)\./.exec(value)?.[1];
    return step === undefined
      ? value.startsWith('{{input.')
      : step !== nodeId && before.has(step) && kinds.get(step) !== 'agent';
  });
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

/** The places where the words differ, from the first to the last. */
export function differences(before: string, after: string): Difference[] {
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
  const found: Difference[] = [];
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
      last: j === b.length,
    });
  }
  return found;
}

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
): Check[] {
  const found: Check[] = [];
  const says = (rule: string): string => (note === '' ? rule : shorten(note));
  const propose = (rule: string, test: CheckTest): void => {
    if (!found.some((one) => JSON.stringify(one.test) === JSON.stringify(test)))
      found.push({ says: rule, test });
  };
  const changed = after.trim() !== '';
  const confirmedBy = witnesses(workflow, node);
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
      return `Orchevia tests that the answer has ${test.words.map((word) => `“${word.trim()}”`).join(' and ')}.`;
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
