/**
 * The workflow that comes out of teaching by example (`learn.ts`): normal
 * steps that a person can open and change. Without an AI it follows the rules
 * that were found; with one, the lessons stand in its task and its answer is
 * compared with the text. Nothing is sent: the answer goes to the Inbox.
 */
import { AUTOMATIC } from './answer-language';
import { hasLanguage, languagesIn } from './answer-language-prompt';
import type { DataChange } from './data-change';
import type { Act, Example, Outcome } from './examples';
import { jsonFields, reasonText, wordForms, type Learned, type Lesson } from './learn';
import type { Language } from './language';
import { PROBLEMS } from './pick';
import type { WatcherKind } from './scheduler';
import {
  arrangeWorkflowPositions,
  CURRENT_SCHEMA_VERSION,
  newId,
  type ConditionClause,
  type NodeConfig,
  type NodeKind,
  type Workflow,
  type WorkflowEdge,
  type WorkflowNode,
} from './workflow';

/** Where new texts come from. The names are the ones that a start by itself
 * fills in (`watch-use.ts`), so nothing has to be connected later. */
export const TEXT_SOURCES = [
  { input: 'text', label: 'I paste them in', kind: null },
  { input: 'mailText', label: 'New mails', kind: 'newMail' },
  { input: 'entryText', label: 'New entries of a site or feed', kind: 'newEntry' },
  { input: 'pageChanges', label: 'A page that changes', kind: 'pageChanged' },
] as const satisfies readonly {
  input: string;
  label: string;
  kind: WatcherKind | null;
}[];
export type TextInput = (typeof TEXT_SOURCES)[number]['input'];

const valueOf = (step: string, name?: string): string =>
  name === undefined ? `node.${step}.output` : `node.${step}.output.${name}`;
const written = (value: string): string => `{{${value}}}`;
/** Fixed text with `{{` in it is no value. */
const literal = (text: string): string => text.replaceAll('{{', '\\{{');

class Draft {
  private readonly nodes: WorkflowNode[] = [];
  private readonly edges: WorkflowEdge[] = [];

  constructor(private readonly input: TextInput) {}

  step(id: string, type: NodeKind, label: string, config: NodeConfig = {}): string {
    this.nodes.push({ id, type, label, config, position: { x: 0, y: 0 } });
    return id;
  }

  join(source: string, target: string, label?: 'true' | 'false'): void {
    const id = `e${String(this.edges.length + 1)}`;
    this.edges.push({ id, source, target, ...(label && { label }) });
  }

  done(name: string): Workflow {
    const places = arrangeWorkflowPositions(this.nodes, this.edges);
    return {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      id: newId('wf'),
      name: name.trim(),
      defaults: { language: AUTOMATIC },
      inputs: [
        {
          name: this.input,
          label: 'The text',
          description: 'A text like the ones in your examples.',
          multiline: true,
          required: true,
        },
      ],
      nodes: this.nodes.map((node) => ({
        ...node,
        position: places[node.id] ?? node.position,
      })),
      edges: this.edges,
    };
  }
}

const tellsInbox = (subject: string, message: string): NodeConfig => ({
  subject,
  message,
  sendTo: 'inbox',
});

/** When there is nothing to do, as a condition. */
function nothingWhen(learned: Learned, input: TextInput): NodeConfig['condition'] {
  const { nothing, picks } = learned;
  if (nothing === null) return undefined;
  const clause = (
    left: string,
    op: 'equals' | 'contains',
    right: string,
  ): ConditionClause => ({
    left,
    op,
    right,
  });
  switch (nothing.why) {
    case 'is':
      return {
        logic: 'or',
        clauses: nothing.words.map((word) =>
          clause(valueOf('read', nothing.value), 'equals', word),
        ),
      };
    case 'missing':
      return {
        logic: 'or',
        clauses: [clause(valueOf('read', nothing.value), 'equals', '')],
      };
    case 'empty':
      return {
        logic: 'and',
        clauses: picks.values.map(({ name }) =>
          clause(valueOf('read', name), 'equals', ''),
        ),
      };
    case 'says':
      return {
        logic: 'or',
        clauses: wordForms(nothing.words).map((word) =>
          clause(`input.${input}`, 'contains', word),
        ),
      };
    case 'below':
    case 'above':
      return {
        logic: 'or',
        clauses: [
          {
            left: valueOf('read', nothing.value),
            op: nothing.why === 'below' ? 'less' : 'greater',
            right: nothing.than,
          },
        ],
      };
  }
}

/** What a run says when a text needs no answer. */
const nothingText = (learned: Learned): string =>
  learned.nothing === null ? '' : `Nothing to do: ${reasonText(learned.nothing)}.`;
const says = (text: string): NodeConfig => ({
  data: { source: text, read: 'text', changes: [] },
});

/** Steps without AI that do what the lessons show. */
export function taughtWorkflow(
  name: string,
  learned: Learned,
  lessons: Lesson[],
  input: TextInput = 'text',
): Workflow {
  const draft = new Draft(input);
  const TEXT = written(`input.${input}`);
  const isData = lessons.every(({ input }) => jsonFields(input) !== null);
  const picks: DataChange = {
    source: TEXT,
    read: isData ? 'json' : 'text',
    changes: [{ op: 'pick', ...learned.picks }],
  };
  const answer = learned.pieces
    .map((piece) =>
      typeof piece === 'string' ? literal(piece) : written(valueOf('read', piece.value)),
    )
    .join('');
  draft.step('start', 'start', 'Start');
  draft.step('read', 'data', 'Pick out the values', { data: picks });
  draft.join('start', 'read');
  const condition = nothingWhen(learned, input);
  if (condition) {
    draft.step('nothing', 'condition', 'Is nothing to do?', { condition });
    draft.step(
      'none',
      'data',
      'Say that nothing is to do',
      says(literal(nothingText(learned))),
    );
    draft.join('nothing', 'none', 'true');
  }
  draft.step('clear', 'condition', 'Is everything clear?', {
    condition: {
      logic: 'and',
      clauses: [{ left: valueOf('read', PROBLEMS), op: 'equals', right: '' }],
    },
  });
  draft.step('answer', 'data', 'Write the answer', says(answer));
  draft.step(
    'tell',
    'message',
    'Put it into my Inbox',
    tellsInbox(name.trim(), written(valueOf('answer'))),
  );
  draft.step(
    'look',
    'message',
    'Ask me to look',
    tellsInbox(
      `Please look: ${name.trim()}`,
      `${written(valueOf('read', PROBLEMS))}\n\n${TEXT}`,
    ),
  );
  draft.step('end', 'end', 'End');
  // Nobody can compare a number that is not clear.
  const byNumber = learned.nothing?.why === 'below' || learned.nothing?.why === 'above';
  if (condition === undefined) {
    draft.join('read', 'clear');
    draft.join('clear', 'answer', 'true');
  } else if (byNumber) {
    draft.join('read', 'clear');
    draft.join('clear', 'nothing', 'true');
    draft.join('nothing', 'answer', 'false');
  } else {
    draft.join('read', 'nothing');
    draft.join('nothing', 'clear', 'false');
    draft.join('clear', 'answer', 'true');
  }
  draft.join('clear', 'look', 'false');
  draft.join('answer', 'tell');
  draft.join('tell', 'end');
  draft.join('look', 'end');
  if (condition) draft.join('none', 'end');
  return draft.done(name);
}

const NOTHING = 'NOTHING-TO-DO';
const LOOK = 'PLEASE-LOOK:';
const NOTHING_TEXT = 'Nothing to do.';

/**
 * The one language of all answers, when a text in another language got an answer
 * in it too. Without that, the examples do not say what happens with a text in
 * another language, and the rule in the task decides.
 */
export function taughtLanguage(lessons: readonly Lesson[]): Language | undefined {
  const spoken = lessons.flatMap(({ input, output }) => {
    const [answer, ...more] = output === null ? [] : languagesIn(output);
    return answer === undefined || more.length > 0
      ? []
      : [
          {
            answer,
            text: languagesIn(input),
            // A few words say too little to decide for every later text.
            isLong: hasLanguage(input) && output !== null && hasLanguage(output),
          },
        ];
  });
  const [first] = spoken;
  if (first === undefined || spoken.some(({ answer }) => answer !== first.answer))
    return undefined;
  const translates = spoken.some(
    ({ text, isLong }) => isLong && text.length > 0 && !text.includes(first.answer),
  );
  return translates ? first.answer : undefined;
}

/** The task of an AI that works like the lessons. */
export function taughtTask(
  lessons: readonly Lesson[],
  input: TextInput = 'text',
): string {
  const shown = lessons.map((lesson, at) =>
    [
      `### Example ${String(at + 1)}`,
      'Text:',
      literal(lesson.input.trim()),
      'Answer:',
      lesson.output === null ? NOTHING : literal(lesson.output.trim()),
    ].join('\n'),
  );
  return [
    'Write the answer to the last text in exactly the same way as in these examples.',
    ...shown,
    [
      '### Rules',
      '- Reply with the answer only, without an introduction.',
      '- Write in the language that the examples show. When each answer is in the language of its text, do the same. When all answers are in one language, use that one.',
      '- Use only facts that stand in the text. Never add a price, a date, a time or a promise.',
      `- When there is nothing to do, as in the examples, reply only ${NOTHING}`,
      `- When a fact that the answer needs is missing or not clear, or the text asks for something that no example shows, reply only ${LOOK} and what is missing.`,
    ].join('\n'),
    ['### The text', written(`input.${input}`)].join('\n'),
  ].join('\n\n');
}

/** An AI writes the answer, and its facts are compared with the text. */
export function taughtByAi(
  name: string,
  lessons: readonly Lesson[],
  agentId: string,
  input: TextInput = 'text',
): Workflow {
  const draft = new Draft(input);
  const TEXT = written(`input.${input}`);
  const language = taughtLanguage(lessons);
  const has = (word: string): NonNullable<NodeConfig['condition']> => ({
    logic: 'or',
    clauses: [{ left: valueOf('answer'), op: 'contains', right: word }],
  });
  draft.step('start', 'start', 'Start');
  draft.step('answer', 'agent', 'Write the answer', {
    prompt: taughtTask(lessons, input),
    agentProfileId: agentId,
    ...(language !== undefined && { language }),
  });
  draft.step('nothing', 'condition', 'Is nothing to do?', { condition: has(NOTHING) });
  draft.step('none', 'data', 'Say that nothing is to do', says(NOTHING_TEXT));
  draft.step('unclear', 'condition', 'Is something missing?', { condition: has(LOOK) });
  draft.step('facts', 'data', 'Compare it with the text', {
    data: {
      source: written(valueOf('answer')),
      changes: [{ op: 'check', sources: [{ name: 'The text', text: TEXT }] }],
    },
  });
  draft.step('clear', 'condition', 'Do all facts stand there?', {
    condition: {
      logic: 'and',
      clauses: [{ left: valueOf('facts'), op: 'equals', right: 'PASS', strict: true }],
    },
  });
  draft.step(
    'tell',
    'message',
    'Put it into my Inbox',
    tellsInbox(name.trim(), written(valueOf('answer'))),
  );
  const title = `Please look: ${name.trim()}`;
  draft.step(
    'look',
    'message',
    'Ask me to look',
    tellsInbox(title, `${written(valueOf('answer'))}\n\n${TEXT}`),
  );
  draft.step(
    'differs',
    'message',
    'Show me what differs',
    tellsInbox(
      title,
      `${written('node.facts.report')}\n\n${written(valueOf('answer'))}\n\n${TEXT}`,
    ),
  );
  draft.step('end', 'end', 'End');
  draft.join('start', 'answer');
  draft.join('answer', 'nothing');
  draft.join('nothing', 'none', 'true');
  draft.join('none', 'end');
  draft.join('nothing', 'unclear', 'false');
  draft.join('unclear', 'look', 'true');
  draft.join('unclear', 'facts', 'false');
  draft.join('facts', 'clear');
  draft.join('clear', 'tell', 'true');
  draft.join('clear', 'differs', 'false');
  for (const step of ['tell', 'look', 'differs']) draft.join(step, 'end');
  return draft.done(name);
}

/** What the workflow of the lessons gives for one text. */
function outcomeOf(workflow: Workflow, output: string | null): Outcome {
  const act = (nodeId: string, text: string): Act => {
    const node = workflow.nodes.find((one) => one.id === nodeId);
    return {
      nodeId,
      step: node?.label ?? nodeId,
      what: `Send “${node?.config.subject ?? ''}” to your Inbox`,
      text,
    };
  };
  if (output === null) {
    const none = workflow.nodes.find((one) => one.id === 'none')?.config.data?.source;
    return { text: (none ?? '').replaceAll('\\{{', '{{'), actions: [] };
  }
  return { text: output.trim(), actions: [act('tell', output.trim())] };
}

/**
 * The lessons as examples of the workflow, so each later change is tested on
 * them. `apart`: texts that nothing was learned from.
 */
export function lessonExamples(
  workflow: Workflow,
  lessons: readonly Lesson[],
  apart: readonly Lesson[] = [],
): Example[] {
  const at = new Date().toISOString();
  const asks = workflow.inputs?.[0]?.name ?? 'text';
  return [...lessons, ...apart].map(({ input, output }, index) => {
    const line = input.trim().split('\n')[0] ?? '';
    return {
      id: '',
      workflowId: workflow.id,
      name: Array.from(line).slice(0, 80).join(''),
      inputs: { [asks]: input },
      at,
      expected: outcomeOf(workflow, output),
      enabled: true,
      ...(index >= lessons.length && { apart: true }),
    };
  });
}

// -- The window -----------------------------------------------------------------

/** A text as the person writes it. `silent`: it gets no answer. */
export interface Shown {
  input: string;
  output: string;
  silent: boolean;
}
export interface TeachDraft {
  name: string;
  shown: Shown[];
}

export const EMPTY: Shown = { input: '', output: '', silent: false };
export const newTeachDraft = (): TeachDraft => ({
  name: '',
  shown: [{ ...EMPTY }, { ...EMPTY }, { ...EMPTY, silent: true }],
});
