/**
 * Converts a workflow of n8n to an Orchevia document, with a report that says
 * for every node and setting what works the same, what is different, what has to
 * be connected again and what is not supported.
 *
 * It is pure and starts nothing. What Orchevia cannot do, or does only with a
 * connection that the person has to choose, becomes a step that is not finished
 * (`unfinished.ts`): every run stops there and says why. The file comes from
 * outside, so nothing of it is followed, and nothing is guessed.
 */
import { textNumber, type DataOp, type DataTest, type FieldPick } from './data-change';
import type { ImportInput, ImportLine, ImportReport, LineResult } from './import-report';
import { errorMessage } from './errors';
import { markExact } from './exact-steps';
import { VERDICT_END, VERDICT_START } from './n8n';
import { chatPlace, chatText, CHAT, isChatMessage } from './n8n-chat';
import {
  field,
  inside,
  isN8nWorkflow,
  isOwnNode,
  isRecord,
  kindName,
  listOf,
  MAX_N8N_TEXT,
  readN8nFile,
  shortType,
  textOf,
  type N8nFileNode,
} from './n8n-file';
import { agentCall, SHELL_WORDS, shellTokens } from './n8n-shell';
import { arrivesAs, broughtBy, isTrigger, startOf } from './n8n-starts';
import { isSecret, webStep, withoutSecrets } from './n8n-web';
import { expressionParts, holdsKey, inert, readExpression, shown } from './n8n-words';
import type { DeveloperNode, DeveloperWorkflow } from './workflow-document';
import { MAX_TIMEOUT_SECS, type ConditionClause, type ConditionOp } from './workflow';

export interface N8nImport {
  document: DeveloperWorkflow;
  report: ImportReport;
  /** What is not the same, in plain words, for a short message. */
  notes: string[];
}

/** One item, a list of them, or only a run can tell. */
type Count = 'one' | 'many' | 'unknown';

/** What a step here gives to the next one. */
interface Output {
  key: string;
  count: Count;
  /** Fields of n8n that are the whole result here. */
  whole: string[];
  /** The result is plain text, so it has no other fields. */
  text?: boolean;
  /** n8n puts the result below this field. */
  under?: string;
  /** Fields that have another name here. */
  names?: Map<string, string>;
  /** A list with one item. */
  first?: boolean;
  /** The step reads a ticket, whose fields have names of their own. */
  ticket?: boolean;
  /** A command, which also has an exit code. */
  command?: boolean;
  /** An answer that n8n puts into `data` when it is no JSON. */
  page?: boolean;
}

/** Where a field of n8n is in a result here. None when the result does not have it. */
function placeIn({ names }: Output, path: string): string | undefined {
  if (names === undefined) return path;
  const [head = ''] = path.split(/[.[]/, 1);
  const name = names.get(head);
  return name === undefined ? undefined : `${name}${path.slice(head.length)}`;
}

/** The fields that a step picks from the result of another one. */
interface Picks {
  /** What n8n also turns into another type. */
  converted: string[];
  source: Output;
  fields: FieldPick[];
}

/** What comes after a node. `list`: a step that works on all items as they are.
 * `step`: one that reads single fields. `end`: nothing, so the items are the
 * result of the run. */
type After = 'list' | 'step' | 'end';

/** Everything about one node while it is converted. */
interface Draft {
  node: N8nFileNode;
  key: string;
  /** Steps that prepare a value for this one. */
  before: DeveloperNode[];
  notes: string[];
  /** Expressions that nobody can follow here. */
  unread: string[];
  /** What the person has to do before this step can run. */
  missing: string[];
  /** Every parameter with an expression that was looked at. */
  seen: Set<string>;
  /** The step before, when a message reads fields of its items. */
  lines?: { source: Output; fields: number };
}

const newDraft = (node: N8nFileNode, key: string): Draft => ({
  node,
  key,
  before: [],
  notes: [],
  unread: [],
  missing: [],
  seen: new Set(),
});

/** Whether the file has the key itself here, and no expression. */
const hidesKey = (name: string, value: string): boolean =>
  value !== '' && !value.startsWith('=') && isSecret(name);

interface Made {
  step: DeveloperNode;
  result: LineResult;
  output?: Omit<Output, 'key'>;
  gives?: ImportLine['gives'];
  apart?: string;
}

const AI_PART =
  /^@n8n\/n8n-nodes-langchain\.(lmChat|lm|embeddings|memory|tool|outputParser|vectorStore|retriever|textSplitter|document|mcpClientTool)/;
/** AI nodes that answer one question with one text. */
const AI_ANSWERS = new Map([
  ['agent', ['output']],
  ['chainLlm', ['text', 'response']],
  ['openAi', ['message.content', 'text', 'content', 'output[0].content[0].text']],
  ['anthropic', ['content[0].text', 'text']],
  ['googleGemini', ['content.parts[0].text', 'text']],
]);
const OTHER_AI = new Set([
  'chainSummarization',
  'informationExtractor',
  'textClassifier',
  'sentimentAnalysis',
]);

/** What to do instead of a node that Orchevia does not have. */
const INSTEAD = new Map([
  [
    'code',
    'The step “Work on a list” can sort, filter and write texts. For more, use a Command step or ask an AI.',
  ],
  [
    'function',
    'The step “Work on a list” can sort, filter and write texts. For more, use a Command step or ask an AI.',
  ],
  [
    'functionItem',
    'The step “Work on a list” can sort, filter and write texts. For more, use a Command step or ask an AI.',
  ],
  [
    'switch',
    'Orchevia chooses between two ways at a time. Use one Condition step for each case.',
  ],
  [
    'splitInBatches',
    'Orchevia has no loop over items. Put the steps of the loop into a workflow of their own, and run it for each item with the step “Run a workflow”.',
  ],
  [
    'respondToWebhook',
    'Nobody waits for an answer here. Delete this step: the result of the step before it is the result of the run.',
  ],
  [
    'merge',
    'Orchevia does not join two lists by a field. Let an AI or a Command step join them.',
  ],
  [
    'googleSheets',
    'Add an app for Google Sheets under Apps, and use the step “App tool”. The step “Read or save a file” can add rows to a table on this computer.',
  ],
  [
    'gmail',
    'Orchevia writes reply drafts only in Outlook, and sends no mail from Gmail. Add an app for Gmail under Apps and use the step “App tool”, or send the text to yourself with “Send a message”.',
  ],
  [
    'microsoftOutlook',
    'The step “Prepare a reply draft” writes an answer into Outlook, and you send it there. For more, add an app for Outlook under Apps and use the step “App tool”.',
  ],
  [
    'emailSend',
    'Orchevia sends mails only to an address that you set up under Automations. Use the step “Send a message”, or an app that can send mails.',
  ],
  [
    'readWriteFile',
    'Use the step “Read or save a file”, and choose the file on this computer.',
  ],
  [
    'ssh',
    'Orchevia does not sign in to other computers. Use a Command step if you must.',
  ],
]);
const AI_INSTEAD =
  'This kind of AI step gives fields or ways that only n8n knows. Use an AI step and say in its task what you want to get back.';

const MISSING_KEY =
  'Save the key in Settings under Keys, and choose it in this step. The file does not have it.';

const ASKS_ONCE = 'n8n asks the AI once for each item. Orchevia asks once.';

const said = (texts: readonly string[]): string => [...new Set(texts)].join(' ');
/** The text of a step has a limit, and a name of a node can be long. */
const clip = (text: string, most: number): string => {
  const letters = Array.from(text);
  return letters.length <= most ? text : `${letters.slice(0, most - 1).join('')}…`;
};

const STRING_OPS = new Map<string, ConditionOp>([
  ['equals', 'equals'],
  ['equal', 'equals'],
  ['notEquals', 'notEquals'],
  ['notEqual', 'notEquals'],
  ['contains', 'contains'],
  ['notContains', 'notContains'],
]);
const NUMBER_OPS = new Map<string, ConditionOp>([
  ['equals', 'equals'],
  ['equal', 'equals'],
  ['notEquals', 'notEquals'],
  ['notEqual', 'notEquals'],
  ['gt', 'greater'],
  ['larger', 'greater'],
  ['lt', 'less'],
  ['smaller', 'less'],
  ['gte', 'greaterOrEqual'],
  ['largerEqual', 'greaterOrEqual'],
  ['lte', 'lessOrEqual'],
  ['smallerEqual', 'lessOrEqual'],
]);

/** One comparison of an If or Filter node, before it is converted. */
interface Test {
  left: string;
  op: ConditionOp;
  right: string;
  strict?: boolean;
  /** n8n compares texts, not numbers. */
  text: boolean;
}

/** The comparisons of an If or Filter node, and those that nobody can follow. */
function readTests(node: N8nFileNode): {
  logic: 'and' | 'or';
  tests: Test[];
  other: string[];
} {
  const tests: Test[] = [];
  const other: string[] = [];
  const conditions = field(node.parameters, 'conditions');
  const add = (
    kind: string,
    operation: string,
    left: string,
    right: string,
    ignoresCase: boolean,
  ): void => {
    const cannot = (why: string): void => {
      other.push(
        `n8n tests ${shown(left) || 'an empty value'} with “${operation}”${right === '' ? '' : ` and ${shown(right)}`}. ${why}`,
      );
    };
    if (right.startsWith('=') || right.includes('{{'))
      return cannot('Orchevia compares only with a fixed text.');
    const strict = left.startsWith(VERDICT_START) && left.endsWith(VERDICT_END);
    const value = strict
      ? `={{ ${left.slice(VERDICT_START.length, -VERDICT_END.length)} }}`
      : left;
    const push = (op: ConditionOp, to: string): void => {
      const text = kind !== 'number';
      tests.push({ left: value, op, right: to, text, ...(strict && { strict }) });
    };
    if (kind === 'boolean') {
      const wanted =
        operation === 'true' || operation === 'false' ? operation : right || 'true';
      if (['true', 'false', 'equals', 'equal'].includes(operation))
        return push('equals', wanted);
      if (operation === 'notEquals' || operation === 'notEqual')
        return push('notEquals', wanted);
      return cannot('Orchevia does not have this test.');
    }
    if (kind === 'string' || kind === '') {
      if (operation === 'empty' || operation === 'isEmpty') return push('equals', '');
      if (operation === 'notEmpty' || operation === 'isNotEmpty')
        return push('notEquals', '');
    }
    const op =
      kind === 'number'
        ? NUMBER_OPS.get(operation)
        : kind === 'string'
          ? STRING_OPS.get(operation)
          : kind === ''
            ? (STRING_OPS.get(operation) ?? NUMBER_OPS.get(operation))
            : undefined;
    if (op === undefined) return cannot('Orchevia does not have this test.');
    if (ignoresCase && right.toLowerCase() !== right.toUpperCase())
      return cannot('n8n ignores capital letters here, and Orchevia does not.');
    push(op, right);
  };
  if (Array.isArray(field(conditions, 'conditions'))) {
    const ignores =
      inside(conditions, 'options', 'caseSensitive') === false ||
      inside(node.parameters, 'options', 'ignoreCase') === true;
    for (const one of listOf(field(conditions, 'conditions')).filter(isRecord))
      add(
        textOf(inside(one, 'operator', 'type')),
        textOf(inside(one, 'operator', 'operation')),
        textOf(field(one, 'leftValue')),
        textOf(field(one, 'rightValue')),
        ignores,
      );
    const logic = field(conditions, 'combinator') === 'or' ? 'or' : 'and';
    return { logic, tests, other };
  }
  // Version 1: { string: [{ value1, operation, value2 }], number: […], … }
  for (const kind of ['string', 'number', 'boolean', 'dateTime'])
    for (const one of listOf(field(conditions, kind)).filter(isRecord))
      add(
        kind,
        textOf(field(one, 'operation')) || (kind === 'number' ? 'smaller' : 'equal'),
        textOf(field(one, 'value1')),
        textOf(field(one, 'value2')),
        false,
      );
  const any = field(node.parameters, 'combineOperation') === 'any';
  return { logic: any ? 'or' : 'and', tests, other };
}

/** The seconds of a Wait node, when Orchevia can wait that long. */
function waitSeconds(node: N8nFileNode): number | null {
  const p = node.parameters;
  const resume = textOf(p.resume);
  if (resume !== '' && resume !== 'timeInterval') return null;
  const units = new Map([
    ['seconds', 1],
    ['minutes', 60],
    ['hours', 3600],
    ['days', 86400],
  ]);
  // n8n leaves out its defaults: 1 hour in version 1, 5 seconds later.
  const [count, unit] = node.version > 1 ? [5, 'seconds'] : [1, 'hours'];
  const amount = Number(p.amount ?? count);
  const secs = Math.round(amount * (units.get(textOf(p.unit) || unit) ?? 0));
  return Number.isFinite(secs) && secs >= 1 && secs <= MAX_TIMEOUT_SECS ? secs : null;
}

/** The field that `={{ $json.id }}` or `id` names. */
function plainField(text: string): string | null {
  if (!text.startsWith('=')) return /^[^{}[\]]{1,200}$/.test(text) ? text : null;
  const parts = expressionParts(text.slice(1)).filter((one) => one.text.trim() !== '');
  const [only] = parts;
  if (parts.length !== 1 || only?.inner === undefined) return null;
  const read = readExpression(only.inner);
  return read !== null &&
    'path' in read &&
    read.node === undefined &&
    read.only === undefined &&
    read.path !== ''
    ? read.path
    : null;
}

/** The list nodes of n8n that are one change of a list here. */
function listChange(node: N8nFileNode): { op: DataOp; notes: string[] } | null {
  const p = node.parameters;
  switch (shortType(node.type)) {
    case 'limit': {
      const count = Number(p.maxItems ?? 1);
      return Number.isInteger(count) && count > 0 && textOf(p.keep) !== 'lastItems'
        ? { op: { op: 'first', count }, notes: [] }
        : null;
    }
    case 'removeDuplicates': {
      const operation = textOf(p.operation);
      if (operation === 'removeItemsSeenInPreviousExecutions') {
        const logic = textOf(p.logic);
        const by = plainField(textOf(p.dedupeValue));
        if (logic !== '' && logic !== 'removeItemsWithAlreadySeenKeyValues') return null;
        return by === null && textOf(p.dedupeValue) !== ''
          ? null
          : {
              op: { op: 'new', ...(by !== null && { field: by }) },
              notes: [
                'Orchevia does not know what n8n has seen before. In the first run every item is new.',
              ],
            };
      }
      if (operation !== '' && operation !== 'removeDuplicateInputItems') return null;
      const compare = textOf(p.compare);
      if (compare === '' || compare === 'allFields')
        return { op: { op: 'unique' }, notes: [] };
      const by = plainField(textOf(p.fieldsToCompare));
      return compare === 'selectedFields' && by !== null && !by.includes(',')
        ? { op: { op: 'unique', field: by }, notes: [] }
        : null;
    }
    case 'sort': {
      const kind = textOf(p.type);
      const fields = listOf(inside(p, 'sortFieldsUi', 'sortField')).filter(isRecord);
      const [by] = fields;
      if ((kind !== '' && kind !== 'simple') || fields.length !== 1 || by === undefined)
        return null;
      return {
        op: {
          op: 'sort',
          field: textOf(by.fieldName),
          ...(textOf(by.order) === 'descending' && { descending: true }),
        },
        notes: [
          'Orchevia sorts texts that are numbers by their size, and puts empty values at the end.',
        ],
      };
    }
    case 'splitOut': {
      const path = textOf(p.fieldToSplitOut).trim();
      const include = textOf(p.include);
      return path === '' ||
        path.includes(',') ||
        plainField(path) === null ||
        (include !== '' && include !== 'noOtherFields')
        ? null
        : {
            op: { op: 'take', path },
            notes: [
              'When the list has plain values and no records, n8n puts each value into a field. Orchevia keeps the values.',
              'It works on one record. When a list comes in, the run stops here.',
              'When the list is empty, n8n does nothing more. Orchevia goes on with an empty list.',
            ],
          };
    }
    default:
      return null;
  }
}

/** The values that a Set node gives, by field. `rest`: other fields go on too. */
interface Values {
  fields: Map<string, string>;
  /** The fields that n8n turns into a number, a yes or no, a list or an object. */
  converted: Set<string>;
  rest: boolean;
  /** Its fields come from an expression that builds a whole object. */
  unread: boolean;
}

function setValues(node: N8nFileNode): Values {
  const p = node.parameters;
  const fields = new Map<string, string>();
  const converted = new Set<string>();
  const rest =
    node.version < 3
      ? p.keepOnlySet !== true
      : p.includeOtherFields === undefined && node.version < 3.3
        ? // These versions say it another way, and leave out their default.
          p.include !== 'none'
        : p.includeOtherFields === true;
  if (textOf(p.mode) === 'raw') {
    const text = textOf(p.jsonOutput);
    try {
      const data: unknown = JSON.parse(text);
      if (isRecord(data))
        for (const [name, value] of Object.entries(data))
          fields.set(
            name,
            typeof value === 'object' ? JSON.stringify(value) : textOf(value),
          );
      return { fields, converted, rest, unread: !isRecord(data) };
    } catch {
      return { fields, converted, rest, unread: true };
    }
  }
  const older = field(p, 'values');
  const lists = [
    { type: '', list: inside(p, 'assignments', 'assignments') },
    { type: '', list: inside(p, 'fields', 'values') },
    ...['string', 'number', 'boolean'].map((type) => ({
      type,
      list: field(older, type),
    })),
  ];
  for (const { type, list } of lists)
    for (const one of listOf(list).filter(isRecord)) {
      const value =
        one.value ??
        one.stringValue ??
        one.numberValue ??
        one.booleanValue ??
        one.arrayValue ??
        one.objectValue ??
        '';
      const name = textOf(one.name);
      fields.set(name, typeof value === 'object' ? JSON.stringify(value) : textOf(value));
      // A later field of the same name takes the place of this one. Version 1 gives
      // each value as it is.
      const kind = type === '' ? textOf(one.type) : type;
      if (node.version >= 2 && /^(?:number|boolean|array|object)(?:Value)?$/.test(kind))
        converted.add(name);
      else converted.delete(name);
    }
  return { fields, converted, rest, unread: false };
}

/** The modes of Merge that only wait for both ways. */
const merges = (node: N8nFileNode): boolean =>
  ['', 'append', 'chooseBranch', 'wait', 'passThrough'].includes(
    textOf(node.parameters.mode),
  );
const isIf = (node: N8nFileNode): boolean => shortType(node.type) === 'if';
/** Nodes that wait for a time or for a person. */
const isPause = (node: N8nFileNode): boolean =>
  ['wait', 'form'].includes(shortType(node.type)) ||
  textOf(node.parameters.operation) === 'sendAndWait';
const isWholeAggregate = (node: N8nFileNode): boolean =>
  textOf(node.parameters.aggregate) === 'aggregateAllItemData' &&
  textOf(node.parameters.include) === '';

export function fromN8n(value: unknown, now: Date = new Date()): N8nImport {
  return new Import(value, now).made();
}

class Import {
  private readonly file;
  private readonly lines: ImportLine[] = [];
  private readonly starts: ImportReport['starts'] = [];
  private readonly roles = new Map<string, 'trigger' | 'step' | 'pass' | 'skip'>();
  private readonly keys = new Map<string, string>();
  private readonly usedKeys = new Set(['start', 'end']);
  private readonly outputs = new Map<string, Output>();
  private readonly sets = new Map<string, Values>();
  private readonly steps = new Map<string, DeveloperNode>();
  private readonly helpers = new Map<string, DeveloperNode[]>();
  /** Steps that can give an empty list, where n8n would stop. */
  private readonly gates = new Map<string, DeveloperNode>();
  private readonly inputs = new Map<string, { preset?: string; from: ImportInput }>();
  private readonly triggers: N8nFileNode[] = [];
  private approvals = false;

  constructor(
    value: unknown,
    private readonly now: Date,
  ) {
    this.file = readN8nFile(value);
  }

  made(): N8nImport {
    this.chooseRoles();
    for (const node of this.file.nodes)
      if (this.roles.get(node.name) === 'step')
        this.keys.set(node.name, this.newKey(node.name));
    const order = this.order();
    for (const node of order) this.convert(node);
    const edges = this.connect();
    this.settings(edges);
    const document = this.document(edges);
    const report: ImportReport = {
      version: 1,
      source: 'n8n',
      name: this.file.name,
      at: this.now.toISOString(),
      lines: this.lines,
      starts: this.starts,
      inputs: [...this.inputs.values()].map(({ from }) => from),
    };
    return { document, report, notes: notesOf(report) };
  }

  // -- What becomes a step -------------------------------------------------------

  private chooseRoles(): void {
    const { nodes, out } = this.file;
    for (const node of nodes) {
      const short = shortType(node.type);
      const role =
        short === 'stickyNote' || AI_PART.test(node.type)
          ? 'skip'
          : node.disabled
            ? 'pass'
            : isTrigger(node.type)
              ? 'trigger'
              : short === 'noOp' ||
                  (short === 'merge' && merges(node)) ||
                  (short === 'aggregate' && isWholeAggregate(node))
                ? 'pass'
                : 'step';
      this.roles.set(node.name, role);
      if (role === 'trigger') this.triggers.push(node);
      if (short === 'set' && role === 'step') {
        this.roles.set(node.name, 'pass');
        this.sets.set(node.name, setValues(node));
      }
    }
    if (this.triggers.length === 0) return;
    // n8n never runs a node that no trigger reaches; neither should the import.
    const reached = new Set(this.triggers.map(({ name }) => name));
    const queue = [...reached];
    for (let next = queue.pop(); next !== undefined; next = queue.pop())
      for (const { to } of out.get(next) ?? [])
        if (!reached.has(to)) {
          reached.add(to);
          queue.push(to);
        }
    for (const { name } of nodes)
      if (this.roles.get(name) !== 'skip' && !reached.has(name))
        this.roles.set(name, 'skip');
  }

  /** Readable, unique and valid (`^[a-zA-Z_][\w-]{0,63}$`). */
  private newKey(name: string): string {
    let base = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40);
    if (!/^[a-z_]/.test(base)) base = `step_${base}`;
    if (base === 'step_') base = 'step';
    let key = base;
    for (let at = 2; this.usedKeys.has(key); at++) key = `${base}_${String(at)}`;
    this.usedKeys.add(key);
    return key;
  }

  /** The nodes, each after those before it. A loop starts at its first node. */
  private order(): N8nFileNode[] {
    const { nodes, before, byName, parts, out } = this.file;
    const open = new Map(
      nodes.map(({ name }) => [name, new Set(before.get(name) ?? [])] as const),
    );
    const done: N8nFileNode[] = [];
    const take = (node: N8nFileNode): void => {
      open.delete(node.name);
      // The parts of an AI node come right before it.
      for (const part of parts.get(node.name) ?? []) {
        const own = byName.get(part.name);
        if (own !== undefined && open.has(part.name)) take(own);
      }
      done.push(node);
      for (const { to } of out.get(node.name) ?? []) open.get(to)?.delete(node.name);
    };
    const first = [
      ...this.triggers,
      ...nodes.filter(({ type }) => !AI_PART.test(type)),
      ...nodes,
    ];
    while (open.size > 0) {
      const next =
        first.find(({ name }) => open.get(name)?.size === 0 && !this.isPart(name)) ??
        // Only a loop is left: go in where something already leads.
        first.find(
          ({ name }) =>
            open.has(name) &&
            (before.get(name) ?? []).some((from) => !open.has(from)) &&
            !this.isPart(name),
        ) ??
        first.find(({ name }) => open.has(name));
      if (next === undefined) break;
      take(next);
    }
    return done;
  }

  private isPart(name: string): boolean {
    return AI_PART.test(this.file.byName.get(name)?.type ?? '');
  }

  // -- Where a value comes from --------------------------------------------------

  /** Whether the items go through this node as they are. */
  private carries(name: string): boolean {
    const node = this.file.byName.get(name);
    if (node === undefined || this.sets.has(name)) return false;
    // Whatever became a step gives its own result, also a Set node.
    const step = this.steps.get(name);
    if (step !== undefined) return step.type === 'condition' || step.type === 'wait';
    return this.roles.get(name) === 'pass' && shortType(node.type) !== 'aggregate';
  }

  /** What comes after a node, also behind nodes that only pass its items on.
   * `pastChoices`: behind an If and an approval too. */
  private after(name: string, pastChoices: boolean): Set<After> {
    const found = new Set<After>();
    const seen = new Set([name]);
    const queue = [name];
    for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
      const node = this.file.byName.get(at);
      const links = this.file.out.get(at) ?? [];
      const isChoice = node !== undefined && isIf(node) && !node.disabled;
      for (const way of isChoice ? [0, 1] : [0])
        if (!links.some(({ output }) => output === way)) found.add('end');
      for (const { to } of links) {
        const next = this.file.byName.get(to);
        if (next === undefined || seen.has(to)) continue;
        seen.add(to);
        const isPassed = this.roles.get(to) === 'pass';
        const isList =
          listChange(next) !== null ||
          ['filter', 'aggregate'].includes(shortType(next.type));
        if (isList && !next.disabled) found.add('list');
        else if (!isPassed) found.add('step');
        const isWait = shortType(next.type) === 'wait' && waitSeconds(next) !== null;
        if (isPassed || isWait || (pastChoices && (isIf(next) || isPause(next))))
          queue.push(to);
      }
    }
    return found;
  }

  /** The nodes whose items come to this one. */
  private origins(name: string): string[] {
    const found = new Set<string>();
    const seen = new Set<string>([name]);
    const queue = [...(this.file.before.get(name) ?? [])];
    for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
      if (seen.has(next)) continue;
      seen.add(next);
      if (this.carries(next)) queue.push(...(this.file.before.get(next) ?? []));
      else found.add(next);
    }
    return [...found];
  }

  /** The items that come in: from one step, or from a start or several steps. */
  private incoming(name: string): { output: Output | null; count: Count } {
    if (this.file.byName.get(name)?.executeOnce === true)
      return { output: this.incomingFrom(this.origins(name)).output, count: 'one' };
    return this.incomingFrom(this.origins(name));
  }

  private incomingFrom(origins: string[], depth = 0): ReturnType<Import['incoming']> {
    const [only] = origins;
    if (only === undefined || depth > 50) return { output: null, count: 'one' };
    if (origins.every((name) => this.roles.get(name) === 'trigger'))
      return { output: null, count: 'one' };
    if (origins.length > 1) return { output: null, count: 'many' };
    // A Set node gives as many items as it gets.
    if (this.sets.has(only))
      return {
        output: null,
        count: this.incomingFrom(this.origins(only), depth + 1).count,
      };
    const node = this.file.byName.get(only);
    if (node !== undefined && this.isAll(node)) return { output: null, count: 'one' };
    const output = this.outputs.get(only) ?? null;
    return { output, count: output?.count ?? 'unknown' };
  }

  private isAll(node: N8nFileNode): boolean {
    return (
      this.roles.get(node.name) === 'pass' &&
      !node.disabled &&
      shortType(node.type) === 'aggregate'
    );
  }

  /** The text for an expression, or why there is none. */
  private follow(
    draft: Draft,
    inner: string,
    how: 'value' | 'line' | 'task',
    from: string,
    depth: number,
  ): string | null {
    const read = readExpression(inner);
    if (read === null || depth > 20) return null;
    if ('run' in read) {
      if (read.run === 'run.date')
        draft.notes.push(
          'The date is the day at the start of the run, on this computer.',
        );
      return `{{${read.run}}}`;
    }
    const { node, path, only } = read;
    if (node !== undefined && !this.file.byName.has(node)) return null;
    const origins =
      node === undefined
        ? this.origins(from)
        : this.carries(node)
          ? this.origins(node)
          : [node];
    if (only === undefined)
      return this.valueOf(draft, origins, path, how, depth, node === undefined);
    // The first of several items is another one than the item that n8n is at, and
    // a web address can give several.
    if (this.incomingFrom(origins).count !== 'one') return null;
    const one = how === 'line' ? 'value' : how;
    return this.valueOf(draft, origins, path, one, depth, false);
  }

  private valueOf(
    draft: Draft,
    origins: string[],
    path: string,
    how: 'value' | 'line' | 'task',
    depth: number,
    direct: boolean,
  ): string | null {
    const triggers = origins.flatMap((name) =>
      this.roles.get(name) === 'trigger' ? (this.file.byName.get(name) ?? []) : [],
    );
    const [trigger] = triggers;
    if (trigger !== undefined && triggers.length === origins.length) {
      const names = new Set(triggers.map((one) => arrivesAs(one, path)));
      const [name] = names;
      // A key that somebody types in would stay in the history of the runs.
      if (names.size !== 1 || name === null || name === undefined || isSecret(path))
        return null;
      return `{{input.${this.ask(name, trigger, path)}}}`;
    }
    const [origin] = origins;
    if (origin === undefined || origins.length > 1) return null;
    const values = this.sets.get(origin);
    if (values !== undefined)
      return this.valueOfSet(draft, origin, values, path, how, depth);
    const all = this.file.byName.get(origin);
    if (all !== undefined && this.isAll(all)) {
      // Every item, as one list.
      const place = textOf(all.parameters.destinationFieldName) || 'data';
      const { output } = this.incomingFrom(this.origins(origin));
      return path === place && output !== null ? `{{node.${output.key}.output}}` : null;
    }
    const output = this.outputs.get(origin);
    return output === undefined ? null : this.fieldOf(draft, output, path, how, direct);
  }

  private valueOfSet(
    draft: Draft,
    origin: string,
    values: Values,
    path: string,
    how: 'value' | 'line' | 'task',
    depth: number,
  ): string | null {
    if (values.unread) return null;
    const preset = values.fields.get(path);
    if (preset === undefined) {
      // What came in does not have what this node puts into the item.
      const isPart = (one: string, of: string): boolean =>
        of === '' || one.startsWith(`${of}.`) || one.startsWith(`${of}[`);
      const isNew = [...values.fields.keys()].some(
        (name) => isPart(name, path) || isPart(path, name),
      );
      return values.rest && !isNew
        ? this.valueOf(draft, this.origins(origin), path, how, depth + 1, true)
        : null;
    }
    // A key that somebody types in would stay in the history of the runs.
    if (hidesKey(path, preset)) return null;
    if (preset.startsWith('=')) {
      const parts = expressionParts(preset.slice(1)).map(({ text, inner }) =>
        inner === undefined ? text : this.follow(draft, inner, how, origin, depth + 1),
      );
      if (parts.every((part) => part !== null)) return parts.join('');
    }
    // The person fills it in when the run starts.
    const name = path.replace(/[^\w-]/g, '_');
    const node = this.file.byName.get(origin);
    if (/^[_-]*$/.test(name.slice(0, 60)) || node === undefined) return null;
    const fixed = preset !== '' && !preset.startsWith('=');
    return `{{input.${this.ask(name, node, path, fixed ? inert(preset) : undefined)}}}`;
  }

  /** The question at the start that holds this field. Two fields that would
   * have the same name get two questions. */
  private ask(name: string, node: N8nFileNode, path: string, preset?: string): string {
    const isStart = (one: string): boolean => this.roles.get(one) === 'trigger';
    const brought = isStart(node.name) && broughtBy(node).includes(name);
    const taken = new Set(brought ? [] : this.triggers.flatMap(broughtBy));
    for (let count = 1; ; count++) {
      const end = count === 1 ? '' : `_${String(count)}`;
      const own = `${name.slice(0, 60 - end.length)}${end}`;
      const known = this.inputs.get(own)?.from;
      if (known === undefined && !taken.has(own)) {
        this.inputs.set(own, {
          from: { input: own, node: node.name, field: path },
          ...(preset !== undefined && { preset }),
        });
        return own;
      }
      // One start or the other brings it, never both.
      const same =
        known?.node === node.name || (isStart(known?.node ?? '') && isStart(node.name));
      if (brought || (same && known?.field === path)) return own;
    }
  }

  private fieldOf(
    draft: Draft,
    output: Output,
    path: string,
    how: 'value' | 'line' | 'task',
    direct: boolean,
  ): string | null {
    const all = `{{node.${output.key}.output}}`;
    if (output.ticket === true) {
      if (path === 'key') return '{{ticket.key}}';
      if (path === 'fields.summary') return '{{ticket.title}}';
      return path === 'fields.description' ? '{{ticket.description}}' : null;
    }
    const many = output.count === 'many';
    if (output.whole.includes(path)) return all;
    if (path === '') {
      if (many && how !== 'task') return null;
      if (many)
        draft.notes.push(
          'n8n asks the AI once for each item. Orchevia asks once, and gives it all items with all of their fields.',
        );
      return all;
    }
    if (output.command === true && path === 'exitCode')
      return `{{node.${output.key}.exitCode}}`;
    if (output.page === true && path === 'data' && how === 'task') {
      draft.notes.push('The AI gets the whole answer of the step before.');
      return all;
    }
    let own = path;
    if (output.under !== undefined) {
      if (own === output.under) return all;
      if (!own.startsWith(`${output.under}.`)) return null;
      own = own.slice(output.under.length + 1);
    } else if (output.text === true) return null;
    const place = placeIn(output, own);
    if (place === undefined) return null;
    own = place;
    if (how === 'line' && direct) {
      const lines = draft.lines ?? { source: output, fields: 0 };
      if (lines.source.key === output.key) {
        draft.lines = { ...lines, fields: lines.fields + 1 };
        return `{{item.${own}}}`;
      }
    }
    if (many && how === 'task') {
      draft.notes.push(
        'n8n asks the AI once for each item. Orchevia asks once, and gives it all items with the fields that the task names.',
      );
      return `{{node.${this.fieldsStep(draft, output, own)}.output}}`;
    }
    if (many) return null;
    return `{{node.${this.partStep(draft, output, own)}.output}}`;
  }

  /** A step that keeps only the fields of a list that an AI step names. */
  private fieldsStep(draft: Draft, output: Output, path: string): string {
    const source = `{{node.${output.key}.output}}`;
    for (const { key, config } of draft.before) {
      const [change] = config.data?.changes ?? [];
      if (config.data?.source !== source || change?.op !== 'fields') continue;
      if (!change.fields.some(({ from }) => from === path))
        change.fields.push({ from: path });
      return key;
    }
    const key = this.newKey(`${draft.key} fields`);
    draft.before.push({
      key,
      type: 'data',
      label: clip(`Fields for ${draft.node.name}`, 120),
      config: { data: { source, changes: [{ op: 'fields', fields: [{ from: path }] }] } },
    });
    return key;
  }

  /** A step that takes one field out of a result, before the step that needs it. */
  private partStep(draft: Draft, output: Output, path: string): string {
    const full =
      output.first === true ? `[0]${path.startsWith('[') ? '' : '.'}${path}` : path;
    const source = `{{node.${output.key}.output}}`;
    const same = draft.before.find(({ config }) => {
      const [change] = config.data?.changes ?? [];
      return (
        config.data?.source === source && change?.op === 'take' && change.path === full
      );
    });
    if (same !== undefined) return same.key;
    const key = this.newKey(`${draft.key} ${path}`);
    draft.before.push({
      key,
      type: 'data',
      label: clip(`${path} for ${draft.node.name}`, 120),
      config: { data: { source, changes: [{ op: 'take', path: full }] } },
    });
    draft.notes.push(
      `When “${path}” is missing or a list comes in, the run stops here. n8n goes on with an empty value, or does this once for each item.`,
    );
    return key;
  }

  /** A parameter of n8n as text for a step here. */
  private read(
    draft: Draft,
    text: string,
    how: 'value' | 'line' | 'task' = 'value',
  ): string {
    if (!text.startsWith('=')) {
      if (!text.includes('{{')) return text;
      draft.unread.push(shown(text));
      draft.notes.push(
        'n8n shows “{{ }}” here as plain text, because the field is fixed.',
      );
      return inert(text);
    }
    return expressionParts(text.slice(1))
      .map((part) => {
        if (part.inner === undefined) return inert(part.text);
        draft.seen.add(shown(part.text));
        const found = this.follow(draft, part.inner, how, draft.node.name, 0);
        if (found !== null) return found;
        draft.unread.push(shown(part.text));
        return inert(part.text);
      })
      .join('');
  }

  // -- One node ------------------------------------------------------------------

  private line(node: N8nFileNode, rest: Partial<ImportLine>): ImportLine {
    const notes = [...new Set(rest.notes ?? [])];
    const line: ImportLine = {
      id: `n${String(this.lines.length + 1)}`,
      part: 'node',
      name: node.name,
      kind: kindName(node.type),
      steps: [],
      result: 'same',
      ...rest,
      notes,
    };
    this.lines.push(line);
    return line;
  }

  private convert(node: N8nFileNode): void {
    const role = this.roles.get(node.name);
    if (role === 'trigger') return this.convertTrigger(node);
    if (role === 'skip') return this.leaveOut(node);
    if (role === 'pass' && !this.reshapes(node)) return this.passOn(node);
    const key = this.keys.get(node.name) ?? this.newKey(node.name);
    this.keys.set(node.name, key);
    const draft = newDraft(node, key);
    const made = this.step(draft);
    this.finish(draft, made);
  }

  private convertTrigger(node: N8nFileNode): void {
    const zone = textOf(this.file.settings.timezone);
    const started = startOf(node, zone === 'DEFAULT' ? '' : zone, withoutSecrets);
    const line = this.line(node, {
      result: started.result,
      notes: [
        ...started.notes,
        ...(node.credentials.length > 0 && started.result !== 'unsupported'
          ? ['The account of n8n is not in the file.']
          : []),
      ],
      steps: ['start'],
      gives: { as: 'items' },
    });
    for (const start of started.starts) this.starts.push({ line: line.id, ...start });
    if (shortType(node.type) === 'executeWorkflowTrigger')
      for (const one of listOf(inside(node.parameters, 'workflowInputs', 'values'))) {
        const path = textOf(field(one, 'name'));
        const name = arrivesAs(node, path);
        if (name !== null && !isSecret(path)) this.ask(name, node, path);
      }
  }

  private leaveOut(node: N8nFileNode): void {
    if (shortType(node.type) === 'stickyNote') {
      const text = textOf(node.parameters.content).trim();
      this.line(node, {
        notes: [
          'It is only a note, so it is not a step.',
          ...(text === '' ? [] : [`It says: ${clip(text, 1_000)}`]),
        ],
      });
      return;
    }
    if (!AI_PART.test(node.type)) {
      this.line(node, {
        notes: [
          `"${node.name}" had no input in n8n, so it never ran there. It was left out.`,
        ],
      });
      return;
    }
    const owners = [...this.file.parts].flatMap(([name, all]) =>
      all.some((part) => part.name === node.name)
        ? [this.keys.get(name) ?? []].flat()
        : [],
    );
    const short = shortType(node.type);
    const model = modelOf(node);
    if (/^lm/.test(short))
      this.line(node, {
        result: 'connect',
        steps: owners,
        notes: [
          model === ''
            ? 'Choose the AI in the step that uses it.'
            : `In n8n the AI was ${model}. Choose the AI in the step that uses it.`,
        ],
      });
    else if (/^outputParser/.test(short))
      this.line(node, {
        result: 'different',
        steps: owners,
        notes: [
          'The task of the AI step says which form the answer has. n8n checks the answer and can ask again. Orchevia does not.',
        ],
      });
    else
      this.line(node, {
        result: 'unsupported',
        steps: owners,
        notes: [
          /^memory/.test(short)
            ? 'The AI step does not remember earlier conversations.'
            : 'The AI step does not have this tool. Give the AI an app under Apps that can do it.',
        ],
      });
  }

  /** Whether a Set node becomes a step: it only picks fields, and something needs
   * its items as they are. Steps that read single fields take them directly. */
  private reshapes(node: N8nFileNode): boolean {
    if (!this.sets.has(node.name)) return false;
    // An If or an approval at the end does not give a result of its own.
    const after = this.after(node.name, true);
    return (after.has('list') || after.has('end')) && this.picks(node) !== null;
  }

  /** The fields that a Set node picks from the step before, when it does nothing
   * else and that step gives records. */
  private picks(node: N8nFileNode): Picks | null {
    const values = this.sets.get(node.name);
    const { output: source } = this.incoming(node.name);
    if (
      values === undefined ||
      values.rest ||
      values.unread ||
      values.fields.size === 0 ||
      source === null ||
      source.text === true ||
      source.ticket === true ||
      source.under !== undefined ||
      // n8n takes only the first item then.
      (node.executeOnce && source.count !== 'one')
    )
      return null;
    const fields: FieldPick[] = [];
    for (const [to, value] of values.fields) {
      const path = value.startsWith('=') ? plainField(value) : null;
      const from = path === null ? undefined : placeIn(source, path);
      if (from === undefined || to === '' || to.trim() !== to || /[.[\]]/.test(to))
        return null;
      fields.push(from === to ? { from } : { from, to });
    }
    return { source, fields, converted: [...values.converted] };
  }

  /** A node that is no step: its neighbours are joined. */
  private passOn(node: N8nFileNode): void {
    const short = shortType(node.type);
    const values = this.sets.get(node.name);
    if (node.disabled)
      this.line(node, {
        notes: [
          `Disabled node "${node.name}" was left out. n8n goes past it too, with the same data.`,
        ],
      });
    else if (values !== undefined) {
      const after = this.after(node.name, false);
      const lost = after.has('end') ? this.lostAtTheEnd(node, values) : null;
      this.line(node, {
        result: values.unread || lost?.isWrong === true ? 'unsupported' : 'different',
        notes: [
          ...(values.unread
            ? [
                'It builds its fields with an n8n expression that Orchevia cannot follow. The steps that need them stop the run.',
              ]
            : after.has('step') || after.has('list')
              ? [
                  'It is not a step of its own. The steps after it use its values directly.',
                  'A fixed value became a question at the start of a run, with this value as its answer. You can change it there.',
                ]
              : ['It is not a step of its own in Orchevia.']),
          ...(lost?.notes ?? []),
          ...(values.unread ? [] : this.valueNotes(node, values)),
        ],
        gives: { as: 'items' },
        apart: 'It is not a step of its own in Orchevia.',
      });
    } else if (short === 'aggregate')
      this.line(node, {
        result: 'different',
        notes: ['It is not a step of its own. A step here gets the whole list anyway.'],
      });
    else if (short === 'merge')
      this.line(node, {
        result: 'different',
        notes: [
          'It is not a step of its own. The step after it waits for both ways, but the lists are not joined into one.',
        ],
      });
    else {
      const text = node.notes.trim();
      this.line(node, {
        notes:
          text === ''
            ? ['It does nothing in n8n, so it is not a step.']
            : [`Placeholder "${node.name}" was left out: ${clip(text, 1_000)}`],
      });
    }
  }

  /** What a run that ends after a Set node does not have, when the node is no
   * step. `isWrong`: the result has other fields than in n8n. */
  private lostAtTheEnd(
    node: N8nFileNode,
    { rest, unread, fields }: Values,
  ): { isWrong: boolean; notes: string[] } | null {
    if (rest && !unread && fields.size === 0) return null;
    const origins = this.origins(node.name);
    const isFirst = origins.every((name) => this.roles.get(name) === 'trigger');
    // A text has no fields that could come back.
    const isText = this.incomingFrom(origins).output?.text === true;
    const notes = [
      'When the run ends here, the result is that of the step before. What this node changes is not in it.',
    ];
    if (!rest && !isFirst && !isText)
      notes.push(
        'Fields that n8n leaves out here are still in that result. To leave them out too, end with the step “Work on a list” and choose “Keep only some fields”.',
      );
    return { isWrong: !isText, notes };
  }

  /** The values of a Set node that Orchevia cannot take over as they are. */
  private valueNotes(node: N8nFileNode, { fields }: Values): string[] {
    return [...fields].flatMap(([name, value]) => {
      if (hidesKey(name, value))
        return [
          `The value of ${name} was left out, because it looks like a key or password. Save it in Settings under Keys and choose it where it is needed.`,
        ];
      if (!value.startsWith('=')) return [];
      const draft = newDraft(node, '');
      const unread = expressionParts(value.slice(1)).some(
        ({ inner }) =>
          inner !== undefined && this.follow(draft, inner, 'task', node.name, 0) === null,
      );
      return unread
        ? [
            `"${node.name}" computes ${name} with an n8n expression that Orchevia cannot follow: ${shown(value)}. It is a question at the start of a run where a step needs it.`,
          ]
        : [];
    });
  }

  private finish(draft: Draft, made: Made): void {
    const { node, key } = draft;
    const { config } = made.step;
    const { count } = this.incoming(node.name);
    let { result } = made;
    const placeholder = made.result === 'unsupported' && config.unfinished !== undefined;
    this.nameTheRest(draft, placeholder);
    if (draft.unread.length > 0) {
      const all = [...new Set(draft.unread)].map(shown).join(', ');
      draft.missing.push(
        `Orchevia cannot follow this n8n expression: ${all}. Write the value yourself, or use a result of a step before.`,
      );
      if (result !== 'connect') result = 'unsupported';
    }
    if (made.step.type === 'approval') {
      // It asks a person anyway, who sees the text.
      draft.notes.unshift(...draft.missing.splice(0));
      if (result === 'unsupported') result = 'different';
    }
    if (draft.missing.length > 0 && config.unfinished === undefined)
      config.unfinished = said(draft.missing);
    if (config.unfinished !== undefined)
      config.unfinished = clip(config.unfinished, 1_900);
    if (
      !placeholder &&
      ['command', 'http', 'workflow', 'approval'].includes(made.step.type)
    )
      if (count === 'many')
        draft.notes.push(
          'n8n does this once for each item. Orchevia does it once, with everything that the step before gave.',
        );
      else if (count === 'unknown')
        draft.notes.push(
          'When a list comes in, n8n does this once for each item. Orchevia does it once.',
        );
    this.failures(draft, made.step);
    const missing = config.unfinished === undefined ? [] : [config.unfinished];
    const notes = [...missing, ...draft.notes];
    if (result === 'same' && notes.length > 0) result = 'different';
    this.steps.set(node.name, made.step);
    this.helpers.set(key, draft.before);
    if (made.output !== undefined) this.outputs.set(node.name, { key, ...made.output });
    if (made.step.type === 'approval') this.approvals = true;
    this.line(node, {
      steps: [key, ...draft.before.map((one) => one.key)],
      result,
      notes,
      ...(made.gives !== undefined && { gives: made.gives }),
      ...(made.apart !== undefined && { apart: made.apart }),
    });
  }

  /** No expression and no option gets lost without a word. */
  private nameTheRest({ node, notes, seen }: Draft, placeholder: boolean): void {
    const left = expressionsIn(node.parameters).filter((text) => !seen.has(text));
    if (left.length > 0) {
      const all = left.slice(0, 10).join(', ');
      const more = left.length > 10 ? ` and ${String(left.length - 10)} more` : '';
      notes.push(
        placeholder
          ? `n8n used these expressions here: ${all}${more}.`
          : `These n8n expressions were not taken over: ${all}${more}.`,
      );
    }
    if (placeholder || shortType(node.type) === 'httpRequest') return;
    const options = ['options', 'otherOptions', 'additionalFields'].flatMap((name) => {
      const value = field(node.parameters, name);
      return isRecord(value) ? Object.keys(value) : [];
    });
    const other = [...new Set(options)].filter((name) => !READ_OPTIONS.has(name));
    if (other.length > 0)
      notes.push(`These options were not taken over: ${clip(other.join(', '), 300)}.`);
  }

  /** What happens when the step fails. */
  private failures({ node, notes }: Draft, step: DeveloperNode): void {
    const { retry, onError } = node;
    if (retry !== null && (step.type === 'http' || step.type === 'agent')) {
      const maxAttempts = Math.min(10, Math.max(1, Math.round(retry.tries)));
      const delayMs = Math.min(60_000, Math.round(retry.wait));
      step.config.retry = { maxAttempts, delayMs };
      if (maxAttempts !== retry.tries || delayMs !== retry.wait)
        notes.push(
          `n8n tries this up to ${String(retry.tries)} times. Orchevia tries up to ${String(maxAttempts)} times, with at most a minute between.`,
        );
    } else if (retry !== null)
      notes.push(
        `n8n tries this up to ${String(retry.tries)} times. Orchevia tries it once.`,
      );
    if (onError === 'continueRegularOutput')
      notes.push('n8n goes on when this fails. Orchevia stops the run.');
    if (node.alwaysOutput)
      notes.push('n8n goes on with an empty item when nothing comes out of this.');
  }

  private step(draft: Draft): Made {
    const { node, key } = draft;
    const label = node.name;
    const short = shortType(node.type);
    const p = node.parameters;
    if (!isOwnNode(node.type))
      return this.stop(
        draft,
        `This node comes from somebody other than n8n (${kindName(node.type)}). Orchevia does not run it. Use another step that does the same.`,
      );
    const picked = this.picks(node);
    if (picked !== null) return this.pickStep(draft, picked);
    if (AI_ANSWERS.has(short) && node.type.startsWith('@n8n/')) return this.ai(draft);
    if (OTHER_AI.has(short)) return this.stop(draft, AI_INSTEAD);
    switch (short) {
      case 'executeCommand':
        return this.command(draft);
      case 'httpRequest':
        return this.web(draft);
      case 'rssFeedRead': {
        const url = this.read(draft, withoutSecrets(textOf(p.url)));
        draft.notes.push(
          'The fields have other names: title, link, date, author, summary and id.',
          'When there are no entries, n8n does nothing more. Orchevia goes on with an empty list.',
        );
        return {
          step: { key, type: 'http', label, config: { http: { url, keep: 'entries' } } },
          result: 'different',
          output: { count: 'many', whole: [], names: new Map(FEED) },
          gives: { as: 'items', list: true, rename: FEED },
        };
      }
      case 'if':
        return this.condition(draft);
      case 'filter':
        return this.filter(draft);
      case 'jira':
        if ((textOf(p.operation) || 'get') !== 'get') break;
        draft.missing.push(
          'Choose the app for Jira again. The account of n8n is not in the file.',
        );
        return {
          step: {
            key,
            type: 'ticket',
            label,
            config: { ticketKey: this.read(draft, textOf(p.issueKey)) },
          },
          result: 'connect',
          output: { count: 'one', whole: [], ticket: true },
          apart: 'A ticket has other fields in Orchevia than in n8n.',
        };
      case 'executeWorkflow':
        return this.subWorkflow(draft);
    }
    if (isPause(node)) return this.pause(draft);
    if (isChatMessage(node)) return this.message(draft);
    const change = listChange(node);
    if (change !== null) return this.list(draft, change);
    const instead = INSTEAD.get(short);
    return this.stop(
      draft,
      `Orchevia does not have the n8n node “${kindName(node.type)}”. ${
        instead ??
        (node.credentials.length > 0
          ? 'Add an app that can do this under Apps, and use the step “App tool”.'
          : 'Use another step that does the same, for example an AI step or a Command step.')
      }`,
    );
  }

  /** A step that stops every run, in place of what Orchevia cannot do. */
  private stop(draft: Draft, why: string): Made {
    return {
      step: {
        key: draft.key,
        type: 'command',
        label: draft.node.name,
        config: { unfinished: why },
      },
      result: 'unsupported',
      output: { count: 'unknown', whole: [''] },
      gives: { as: 'items' },
    };
  }

  private command(draft: Draft): Made {
    const { node, key } = draft;
    const label = node.name;
    const command = this.read(draft, textOf(node.parameters.command));
    const output = {
      count: 'one' as const,
      whole: ['stdout'],
      text: true,
      command: true,
    };
    const gives = { as: 'text' as const, fields: ['stdout'] };
    const hidden = holdsKey(command);
    if (hidden)
      draft.missing.push(
        'The command seems to have a key or password in it, so it was not taken over. Write it here, and choose the key from Settings.',
      );
    if (draft.unread.length > 0 || hidden)
      // The text left in place would run as code.
      return {
        step: { key, type: 'command', label, config: {} },
        result: 'unsupported',
        output,
        gives,
      };
    const { argv, workingDir } = readCommand(command);
    const folder = workingDir === undefined ? {} : { workingDir };
    const agent = agentCall(argv);
    if (agent !== null) {
      draft.notes.push(
        ...(agent.model === undefined
          ? []
          : [
              `"${label}" asked for the model ${agent.model}. Choose an AI that uses it.`,
            ]),
        'The command asked an AI, so it became an AI step.',
      );
      draft.missing.push('Read the task and choose the AI for this step.');
      return {
        step: {
          key,
          type: 'agent',
          label,
          role: 'implementation',
          config: { prompt: agent.prompt, ...folder },
        },
        result: 'connect',
        output,
        gives,
      };
    }
    if (command.includes('{{') && argv[1] === '-c')
      draft.notes.push(
        `"${label}" runs a shell command with values inserted into its text, as in n8n. Check them before you use it.`,
      );
    if (argv.length === 0) draft.missing.push('The node has no command. Write it here.');
    else
      draft.missing.push(
        'This command comes from a file and would run on your computer. Read it, and then choose “Use this command”.',
      );
    draft.notes.push('n8n ran the command on its own computer.');
    return {
      step: { key, type: 'command', label, config: { args: argv, ...folder } },
      result: 'different',
      output,
      gives,
    };
  }

  private web(draft: Draft): Made {
    const { node, key } = draft;
    const p = node.parameters;
    const { http, left, notes, needsKey } = webStep(p, (text) => this.read(draft, text));
    draft.notes.push(
      'When the answer is a list, n8n makes one item of each entry, and does nothing more when it is empty. Orchevia keeps the answer as it came.',
      ...notes,
    );
    draft.missing.push(...left);
    if (needsKey) draft.missing.push(MISSING_KEY);
    const options = inside(p, 'options', 'response', 'response');
    const text = field(options, 'responseFormat') === 'text';
    const whole = text ? [textOf(field(options, 'outputPropertyName')) || 'data'] : [];
    return {
      step: { key, type: 'http', label: node.name, config: { http } },
      result: needsKey ? 'connect' : left.length > 0 ? 'unsupported' : 'different',
      output: {
        count: text ? 'one' : 'unknown',
        whole,
        text,
        page: textOf(field(options, 'responseFormat')) === '',
        ...(field(options, 'fullResponse') === true && { under: 'body' }),
      },
      gives: text
        ? { as: 'text', fields: whole }
        : {
            as: 'items',
            ...(field(options, 'responseFormat') !== 'json' && { page: true }),
          },
    };
  }

  private list(draft: Draft, { op, notes }: { op: DataOp; notes: string[] }): Made {
    const { node, key } = draft;
    const { output } = this.incoming(node.name);
    draft.notes.push(...notes);
    draft.seen = new Set(expressionsIn(node.parameters));
    const by = 'field' in op ? op.field : op.op === 'take' ? op.path : undefined;
    let own: DataOp = op;
    if (output?.names !== undefined && by !== undefined) {
      const path = placeIn(output, by);
      if (path === undefined) draft.unread.push(by);
      else
        own = (
          op.op === 'take' ? { op: 'take', path } : { ...op, field: path }
        ) as DataOp;
    }
    if (output?.under !== undefined && op.op === 'take')
      if (op.path.startsWith(`${output.under}.`))
        own = { op: 'take', path: op.path.slice(output.under.length + 1) };
    if (output === null || output.text === true)
      draft.missing.push('Choose the list that this step works on.');
    if (op.op === 'new') this.gate(draft);
    return {
      step: {
        key,
        type: 'data',
        label: node.name,
        config: {
          data: {
            source: output === null ? '' : `{{node.${output.key}.output}}`,
            changes: [own],
          },
        },
      },
      result: 'same',
      output: {
        count: op.op === 'first' && op.count === 1 ? 'one' : 'many',
        whole: [],
        ...(op.op === 'first' && op.count === 1 && { first: true }),
        ...(op.op !== 'take' && output?.names !== undefined && { names: output.names }),
      },
      gives: { as: 'items', list: true, ...this.renamed(op, output) },
    };
  }

  /** The names that the fields of a list have here. */
  private renamed(op: DataOp, output: Output | null): { rename?: [string, string][] } {
    const names = [...(output?.names ?? [])];
    return op.op === 'take' || names.every(([from, to]) => from === to)
      ? {}
      : { rename: names };
  }

  /** n8n stops when a list is empty. Here a condition asks for that. */
  private gate({ node, key }: Draft): void {
    if ((this.file.out.get(node.name) ?? []).length === 0) return;
    this.gates.set(key, {
      key: this.newKey(`${key} left`),
      type: 'condition',
      label: clip(`Anything left after ${node.name}?`, 120),
      config: {
        condition: {
          logic: 'and',
          clauses: [{ left: `node.${key}.output`, op: 'notEquals', right: '[]' }],
        },
      },
    });
  }

  private pickStep(draft: Draft, { source, fields, converted }: Picks): Made {
    const { node, key } = draft;
    this.sets.delete(node.name);
    draft.seen = new Set(expressionsIn(node.parameters));
    draft.notes.push('A field that is missing is empty here. n8n leaves it out.');
    if (converted.length > 0)
      draft.notes.push(
        `n8n changes the type of ${converted.join(', ')}, such as from the text "12" to the number 12. Here each value stays as it is.`,
      );
    // Lines of plain text would become empty records.
    const isPage = source.page === true && fields.some(({ from }) => from === 'data');
    if (isPage)
      draft.notes.push(
        'When the answer is not JSON, the run stops here. n8n puts such an answer into the field “data”.',
      );
    const isList = source.count === 'many' || source.first === true;
    return {
      step: {
        key,
        type: 'data',
        label: node.name,
        config: {
          data: {
            source: `{{node.${source.key}.output}}`,
            ...(isPage && { read: 'json' as const }),
            changes: [{ op: 'fields', fields }],
          },
        },
      },
      result: 'same',
      output: {
        count: source.count,
        whole: [],
        // Every other field is gone, so nothing after it can read one.
        names: new Map(fields.map(({ from, to = from }) => [to, to])),
        ...(source.first === true && { first: true }),
      },
      gives: { as: 'items', ...(isList && { list: true }) },
    };
  }

  private message(draft: Draft): Made {
    const { node, key } = draft;
    const { count } = this.incoming(node.name);
    const { text, notes } = chatText(node);
    let message = this.read(draft, text, 'line');
    draft.notes.push(...notes);
    if (draft.lines !== undefined && draft.unread.length === 0) {
      const helper = this.newKey(`${key} text`);
      draft.before.push({
        key: helper,
        type: 'data',
        label: clip(`Text for ${node.name}`, 120),
        config: {
          data: {
            source: `{{node.${draft.lines.source.key}.output}}`,
            changes: [{ op: 'text', template: message }],
          },
        },
      });
      message = `{{node.${helper}.output}}`;
      if (count !== 'one')
        draft.notes.push(
          'n8n sends one message for each item. Orchevia sends one message with a line for each item.',
        );
    } else if (count === 'many')
      draft.notes.push('n8n sends this once for each item. Orchevia sends it once.');
    // Without a choice a message goes to every service that is on, so it stays
    // on this computer until the person chooses.
    const place = chatPlace(node);
    draft.missing.push(
      place === ''
        ? `Choose who gets this message. In n8n it went to ${kindName(node.type)}.`
        : `Choose who gets this message. In n8n it went to ${clip(place, 200)} in ${kindName(node.type)}.`,
    );
    return {
      step: {
        key,
        type: 'message',
        label: node.name,
        config: { message, sendTo: 'inbox' },
      },
      result: 'connect',
      output: { count: count === 'one' ? 'one' : 'unknown', whole: [], text: true },
      gives: {
        as: 'text',
        fields: CHAT.get(shortType(node.type))?.fields ?? [],
        chat: shortType(node.type),
      },
    };
  }

  private pause(draft: Draft): Made {
    const { node, key } = draft;
    const p = node.parameters;
    const secs = shortType(node.type) === 'wait' ? waitSeconds(node) : null;
    if (secs !== null)
      return {
        step: { key, type: 'wait', label: node.name, config: { waitSecs: secs } },
        result: 'same',
      };
    const message = this.read(
      draft,
      textOf(p.message) || node.notes || 'Approve to continue.',
    );
    const resume = textOf(p.resume);
    draft.notes.push(
      shortType(node.type) === 'wait' && resume !== 'webhook' && resume !== 'form'
        ? `Wait node "${node.name}" waits longer than 12 hours or until a date. Orchevia asks you to go on instead.`
        : 'n8n asks in another app or waits for a call from the internet. Orchevia asks you in the app.',
      'When you decline, the run stops here. n8n goes on and says that somebody declined.',
    );
    return {
      step: { key, type: 'approval', label: node.name, config: { message } },
      result: 'different',
      output: { count: 'one', whole: [], text: true },
    };
  }

  private condition(draft: Draft): Made {
    const { node, key } = draft;
    // Each comparison that is not taken over is named with its expression.
    draft.seen = new Set(expressionsIn(node.parameters));
    const { count } = this.incoming(node.name);
    const { logic, tests, other } = readTests(node);
    const clauses = tests.flatMap((test): ConditionClause[] => {
      const known = draft.unread.length;
      const text = this.read(draft, test.left).trim();
      if (draft.unread.length > known) return [];
      const ref = /^\{\{\s*([^{}]+?)\s*\}\}$/.exec(text)?.[1];
      if (ref === undefined) {
        other.push(
          `n8n compares ${shown(test.left) || 'an empty value'}. Orchevia compares one result of a step or one answer from the start.`,
        );
        return [];
      }
      return [
        {
          left: ref,
          op: test.op,
          right: test.right,
          ...(test.strict && { strict: true }),
        },
      ];
    });
    if (tests.length + other.length === 0) other.push('The node compares nothing.');
    if (count === 'many')
      other.push(
        'n8n sends each item its own way. Orchevia chooses one way for the whole run.',
      );
    if (other.length > 0) draft.missing.push(...other, 'Set what this step asks.');
    return {
      step: {
        key,
        type: 'condition',
        label: node.name,
        config: { condition: { logic, clauses } },
      },
      result: other.length > 0 ? 'unsupported' : 'same',
      gives: { as: 'way' },
    };
  }

  private filter(draft: Draft): Made {
    const { node, key } = draft;
    const { output, count } = this.incoming(node.name);
    draft.seen = new Set(expressionsIn(node.parameters));
    if (output === null || output.text === true || count === 'one') {
      const made = this.condition(draft);
      draft.notes.push(
        `Filter "${node.name}" became a condition: the steps after it run only when it matches, otherwise the run ends.`,
      );
      return made;
    }
    const { logic, tests, other } = readTests(node);
    const changes = tests.flatMap((test): DataOp[] => {
      const path = plainField(test.left);
      const own = path === null ? undefined : placeIn(output, path);
      const known = KEEPS.get(test.op);
      const empty = test.right === '' && KEEPS_EMPTY.get(test.op);
      if (own === undefined || known === undefined) {
        other.push(
          `n8n keeps items where ${shown(test.left)} passes a test that Orchevia cannot do on a list.`,
        );
        return [];
      }
      return [
        empty
          ? { op: 'keep', field: own, test: empty }
          : {
              op: 'keep',
              field: own,
              test: known,
              value: inert(test.right),
              // A list compares numbers as numbers, and these are texts.
              ...(test.text &&
                ['is', 'isNot'].includes(known) &&
                textNumber(test.right) !== null && { exact: true }),
            },
      ];
    });
    if (logic === 'or' && tests.length + other.length > 1)
      other.push('n8n keeps an item when one test fits. Orchevia keeps it when all fit.');
    if (tests.length + other.length === 0) other.push('The node compares nothing.');
    if (other.length > 0)
      draft.missing.push(...other, 'Set which items this step keeps.');
    if (count === 'unknown')
      draft.notes.push(
        'It works on a list. When one record comes in, the run stops here.',
      );
    this.gate(draft);
    return {
      step: {
        key,
        type: 'data',
        label: node.name,
        config: { data: { source: `{{node.${output.key}.output}}`, changes } },
      },
      result: other.length > 0 ? 'unsupported' : 'same',
      output: {
        count: 'many',
        whole: [],
        ...(output.names !== undefined && { names: output.names }),
      },
      gives: { as: 'items', list: true, ...this.renamed({ op: 'unique' }, output) },
    };
  }

  private ai(draft: Draft): Made {
    const { node, key } = draft;
    const p = node.parameters;
    const short = shortType(node.type);
    const resource = textOf(p.resource);
    const operation = textOf(p.operation);
    if (
      !['', 'text'].includes(resource) ||
      !['', 'message', 'response', 'complete'].includes(operation)
    )
      return this.stop(
        draft,
        'This AI node works with pictures, sound or files, or with an assistant of the service. Use an AI step and say what you want to get back.',
      );
    const { count } = this.incoming(node.name);
    const chat = this.triggers.some(({ type }) => /chatTrigger$/i.test(type));
    const asked =
      textOf(p.text) ||
      textOf(p.prompt) ||
      messagesText(p) ||
      (chat && short !== 'openAi' ? '={{ $json.chatInput }}' : '');
    const system =
      textOf(inside(p, 'options', 'systemMessage')) ||
      textOf(inside(p, 'options', 'system'));
    const texts = [system, asked]
      .filter((text) => text.trim() !== '')
      .map((text) => this.read(draft, text, 'task').trim());
    if (asked === '') draft.missing.push('Write what the AI should do in this step.');
    if (system !== '')
      draft.notes.push('The system message of n8n is the first part of the task.');
    const parts = this.file.parts.get(node.name) ?? [];
    const partNodes = parts.flatMap(({ name }) => this.file.byName.get(name) ?? []);
    const tools = parts.filter(({ kind }) => kind === 'ai_tool').map(({ name }) => name);
    if (tools.length > 0)
      draft.missing.push(
        `In n8n this AI could use: ${tools.join(', ')}. Give the AI of this step apps that can do the same, or change its task.`,
      );
    const parser = partNodes.find(
      ({ type }) => shortType(type) === 'outputParserStructured',
    );
    const form =
      parser === undefined
        ? ''
        : textOf(parser.parameters.jsonSchemaExample) ||
          textOf(parser.parameters.inputSchema) ||
          textOf(parser.parameters.jsonSchema);
    if (form !== '')
      texts.push(`Answer only with JSON, like this form or example:\n${inert(form)}`);
    const model = [node, ...partNodes].map(modelOf).find((name) => name !== '') ?? '';
    draft.missing.push(
      model === ''
        ? 'Read the task and choose the AI for this step.'
        : `Read the task and choose the AI for this step. In n8n it was ${model}.`,
    );
    if (
      count === 'many' &&
      !draft.notes.some((note) => note.startsWith(ASKS_ONCE.slice(0, -1)))
    )
      draft.notes.push(ASKS_ONCE);
    const whole = AI_ANSWERS.get(short) ?? [];
    return {
      step: {
        key,
        type: 'agent',
        label: node.name,
        role: 'implementation',
        config: { prompt: texts.join('\n\n') },
      },
      result: 'connect',
      output:
        form === ''
          ? { count: 'one', whole, text: true }
          : { count: 'one', whole, under: whole[0] ?? 'output' },
      gives: { as: 'text', fields: whole },
    };
  }

  private subWorkflow(draft: Draft): Made {
    const { node, key } = draft;
    const p = node.parameters;
    const chosen = field(p, 'workflowId');
    const name =
      textOf(field(chosen, 'cachedResultName')) ||
      textOf(field(chosen, 'value')) ||
      textOf(chosen);
    const given = inside(p, 'workflowInputs', 'value');
    const values = Object.entries(isRecord(given) ? given : {}).flatMap(
      ([input, value]): [string, string][] => {
        const to = input.replace(/[^\w-]/g, '_').slice(0, 60);
        if (/^[_-]*$/.test(to)) return [];
        if (isSecret(input)) {
          draft.missing.push(MISSING_KEY);
          return [];
        }
        return [[to, this.read(draft, textOf(value))]];
      },
    );
    draft.missing.push(
      name === '' || name.startsWith('=')
        ? 'Import the workflow that n8n ran here too, and choose it in this step.'
        : `Import the workflow “${clip(name, 200)}” from n8n too, and choose it in this step.`,
    );
    if (textOf(p.mode) === 'each')
      draft.missing.push(
        'n8n runs it once for each item. Switch on “Run once for each item of a list” if you want that.',
      );
    if (inside(p, 'options', 'waitForSubWorkflow') === false)
      draft.notes.push(
        'n8n does not wait for that workflow. Orchevia waits for its result.',
      );
    return {
      step: {
        key,
        type: 'workflow',
        label: node.name,
        config: values.length === 0 ? {} : { workflowInputs: Object.fromEntries(values) },
      },
      result: 'connect',
      output: { count: 'unknown', whole: [''] },
      gives: { as: 'items' },
    };
  }

  // -- The ways between the steps -------------------------------------------------

  private connect(): DeveloperWorkflow['edges'] {
    const { out, byName } = this.file;
    const loops = this.backToLoops();
    const END = '\u0000end';
    // A node that is no step joins its neighbours. A way that ends in one ends
    // the workflow.
    const targets = (from: string, first: string): string[] => {
      const found = new Set<string>();
      const seen = new Set<string>([from]);
      const queue = [first];
      for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
        if (this.steps.has(name)) {
          found.add(name);
          continue;
        }
        if (this.roles.get(name) !== 'pass') found.add(END);
        if (seen.has(name) || this.roles.get(name) !== 'pass') continue;
        seen.add(name);
        const next = out.get(name) ?? [];
        if (next.length === 0) found.add(END);
        queue.push(...next.map(({ to }) => to));
      }
      return [...found];
    };
    const edges: DeveloperWorkflow['edges'] = [];
    const add = (from: string, to: string, label?: string): void => {
      if (edges.some((e) => e.from === from && e.to === to && e.label === label)) return;
      edges.push({ from, to, ...(label !== undefined && { label }) });
    };
    const keyOf = (name: string): string => this.steps.get(name)?.key ?? 'end';
    const sources = [
      ...this.triggers.map(({ name }) => name),
      ...this.file.nodes
        .filter(({ name }) => this.steps.has(name))
        .map(({ name }) => name),
    ];
    for (const from of sources) {
      const step = this.steps.get(from);
      const fromKey = step?.key ?? 'start';
      for (const link of out.get(from) ?? []) {
        const label =
          step?.type === 'condition'
            ? link.output === 0
              ? 'true'
              : 'false'
            : link.output === 1 && byName.get(from)?.onError === 'continueErrorOutput'
              ? 'failure'
              : undefined;
        for (const to of targets(from, link.to)) {
          if (to === END && fromKey === 'start') continue;
          if (to === from || loops.has(`${from}\u0000${to}`)) {
            this.note(
              from,
              `The n8n loop through "${from}" was not converted. The step runs once.`,
            );
            continue;
          }
          add(fromKey, to === END ? 'end' : keyOf(to), label);
        }
      }
    }
    const steps = [...this.steps.values()];
    const incoming = new Set(edges.map((e) => e.to));
    for (const { key } of steps) if (!incoming.has(key)) add('start', key);
    for (const step of steps) {
      const labels = edges.filter((e) => e.from === step.key).map((e) => e.label);
      if (step.type === 'condition') {
        if (!labels.includes('true')) add(step.key, 'end', 'true');
        if (!labels.includes('false')) add(step.key, 'end', 'false');
      } else if (labels.every((label) => label === 'failure')) add(step.key, 'end');
    }
    if (steps.length === 0) add('start', 'end');
    return this.withHelpers(edges);
  }

  /** The ways that lead back into a loop over items, as `from\0to`. */
  private backToLoops(): Set<string> {
    const { out, nodes } = this.file;
    const back = new Set<string>();
    for (const { name, type } of nodes) {
      if (shortType(type) !== 'splitInBatches' || !this.steps.has(name)) continue;
      const seen = new Set<string>([name]);
      const queue = [name];
      for (let at = queue.pop(); at !== undefined; at = queue.pop())
        for (const { to } of out.get(at) ?? []) {
          // Also through nodes that are no steps, so every step of the loop.
          if (to === name) for (const one of seen) back.add(`${one}\u0000${name}`);
          if (seen.has(to)) continue;
          seen.add(to);
          queue.push(to);
        }
      for (const one of seen) back.add(`${one}\u0000${name}`);
    }
    return back;
  }

  private note(name: string, text: string): void {
    const line = this.lines.find((one) => one.part === 'node' && one.name === name);
    if (line === undefined || line.notes.includes(text)) return;
    line.notes.push(text);
    if (line.result === 'same') line.result = 'different';
  }

  private withHelpers(edges: DeveloperWorkflow['edges']): DeveloperWorkflow['edges'] {
    const made: DeveloperWorkflow['edges'] = [];
    const firstOf = (key: string): string => this.helpers.get(key)?.[0]?.key ?? key;
    for (const { key } of this.steps.values()) {
      const chain = [...(this.helpers.get(key) ?? []).map((one) => one.key), key];
      chain.slice(1).forEach((to, at) => made.push({ from: chain[at] ?? key, to }));
    }
    for (const { from, to, label } of edges) {
      const gate = label === undefined ? this.gates.get(from) : undefined;
      if (gate === undefined || to === 'end') {
        made.push({ from, to: firstOf(to), ...(label !== undefined && { label }) });
        continue;
      }
      if (!made.some((e) => e.to === gate.key))
        made.push({ from, to: gate.key }, { from: gate.key, to: 'end', label: 'false' });
      made.push({ from: gate.key, to: firstOf(to), label: 'true' });
    }
    // A gate that nothing follows is not needed.
    for (const [key, gate] of this.gates)
      if (!made.some((e) => e.to === gate.key)) this.gates.delete(key);
      else this.lines.find((one) => one.steps[0] === key)?.steps.push(gate.key);
    return this.oneStart(made);
  }

  /** Several starts of n8n can lead to different parts. Here one start leads to
   * all of them, so the person has to choose. */
  private oneStart(edges: DeveloperWorkflow['edges']): DeveloperWorkflow['edges'] {
    const places = this.triggers.map((node) => ({
      name: node.name,
      to: (this.file.out.get(node.name) ?? []).map(({ to }) => to).sort(),
    }));
    if (new Set(places.map(({ to }) => JSON.stringify(to))).size < 2) return edges;
    const key = this.newKey('choose the start');
    const why = `n8n starts another part for each start: ${places
      .map(
        ({ name, to }) =>
          `“${name}” starts ${to.length === 0 ? 'nothing' : to.join(' and ')}`,
      )
      .join(
        ', ',
      )}. Orchevia would start all parts. Make a copy of this workflow for each start, delete the other parts there, and then delete this step.`;
    this.steps.set(`\u0000${key}`, {
      key,
      type: 'command',
      label: 'Which part?',
      config: { unfinished: clip(why, 1_900) },
    });
    this.setting('Several starts', 'unsupported', [why], [key]);
    return [
      { from: 'start', to: key },
      ...edges.map((e) => (e.from === 'start' ? { ...e, from: key } : e)),
    ];
  }

  // -- The whole workflow ---------------------------------------------------------

  private setting(
    name: string,
    result: LineResult,
    notes: string[],
    steps: string[] = [],
  ): void {
    this.lines.push({
      id: `w${String(this.lines.length + 1)}`,
      part: 'workflow',
      name,
      steps,
      result,
      notes,
    });
  }

  private settings(edges: DeveloperWorkflow['edges']): void {
    const { settings, active, remembers, pinned, lost, nodes } = this.file;
    if (active)
      this.setting('Switched on', 'different', [
        'It is switched on in n8n. Here nothing starts by itself. Switch it off in n8n before you switch on a start here, or both do the work.',
      ]);
    const zone = textOf(settings.timezone);
    if (this.starts.some(({ start }) => start.by === 'time'))
      this.setting(
        'Time zone',
        this.starts.some(({ timezone }) => timezone !== undefined) ? 'same' : 'different',
        this.starts.some(({ timezone }) => timezone !== undefined)
          ? [`The proposal uses the same time zone: ${zone}.`]
          : [
              'The file does not say which time zone n8n used. The proposal uses the one of this computer. Check the time.',
            ],
      );
    else if (zone !== '' && zone !== 'DEFAULT')
      this.setting('Time zone', 'different', [
        `n8n used ${clip(zone, 60)}. Dates of a run here are those of this computer.`,
      ]);
    if (textOf(settings.errorWorkflow) !== '')
      this.setting('Error workflow', 'connect', [
        'n8n starts another workflow when this one fails. Import that one too, and let it start under Automations with “Another workflow fails”.',
      ]);
    const limit = Number(settings.executionTimeout ?? -1);
    if (limit > 0)
      this.setting('Time limit', 'different', [
        `n8n stops a run after ${String(limit)} seconds. Orchevia has a time limit for each step, not for the whole run.`,
      ]);
    const parallel = edges.some(
      (one) =>
        one.label !== 'failure' &&
        edges.some(
          (two) => one !== two && one.from === two.from && one.label === two.label,
        ),
    );
    if (parallel)
      this.setting('Order of the steps', 'different', [
        settings.executionOrder === 'v1'
          ? 'n8n finishes one way before it starts the next one. Orchevia does ways that do not wait for each other at the same time.'
          : 'n8n does the first step of each way, then the second one. Orchevia does ways that do not wait for each other at the same time.',
      ]);
    if (remembers)
      this.setting('Static data', 'unsupported', [
        'n8n remembered something between the runs, for example the last entry it had seen. Orchevia does not take it over, so the first run can find old entries again.',
      ]);
    if (pinned.size > 0)
      this.setting('Pinned data', 'different', [
        'n8n uses pinned data only when somebody tests the workflow. Runs here do not use it. You can use it to compare with n8n.',
      ]);
    if (Object.keys(settings).some((name) => /^save|^callerPolicy$/.test(name)))
      this.setting('Saved runs and access', 'different', [
        'Orchevia keeps its runs as your own settings say, and only you can start this workflow.',
      ]);
    const back = this.loop(edges);
    if (back)
      this.setting('Loop', 'different', [
        'The workflow comes back to a step. n8n has no limit for that. Orchevia does each step once until you set “How often it may run in one run” in the steps of the loop.',
      ]);
    if (lost.length > 0)
      this.setting('Connections', 'different', [
        `The file connects nodes that it does not have: ${clip(lost.join(', '), 500)}. These connections are left out.`,
      ]);
    if (nodes.some(({ type }) => shortType(type) === 'executeCommand'))
      this.setting('Commands', 'different', [
        'Commands run on this computer. Read each one before you use it.',
      ]);
  }

  private loop(edges: DeveloperWorkflow['edges']): boolean {
    // Take away steps that nothing leads to. What is left goes in a circle.
    const left = new Map<string, number>();
    for (const { to } of edges) left.set(to, (left.get(to) ?? 0) + 1);
    const keys = new Set(edges.flatMap(({ from, to }) => [from, to]));
    const open = [...keys].filter((key) => !left.has(key));
    let gone = 0;
    for (let key = open.pop(); key !== undefined; key = open.pop()) {
      gone++;
      for (const { from, to } of edges) {
        if (from !== key) continue;
        const count = (left.get(to) ?? 0) - 1;
        left.set(to, count);
        if (count === 0) open.push(to);
      }
    }
    return gone < keys.size;
  }

  private document(edges: DeveloperWorkflow['edges']): DeveloperWorkflow {
    const steps: DeveloperNode[] = [];
    const place = new Map(this.file.nodes.map(({ name }, at) => [name, at]));
    const all = [...this.steps].sort(
      ([a], [b]) => (place.get(a) ?? -1) - (place.get(b) ?? -1),
    );
    for (const [, step] of all) {
      const gate = this.gates.get(step.key);
      steps.push(...(this.helpers.get(step.key) ?? []), step, ...(gate ? [gate] : []));
    }
    const inputs = [...this.inputs].map(([name, { preset, from }]) => {
      const label = clip(from.field, 100);
      return preset === undefined
        ? { name, label, required: true }
        : { name, label, default: preset };
    });
    const document: DeveloperWorkflow = {
      version: 1,
      name: clip(this.file.name, 200) || 'Imported from n8n',
      nodes: [
        { key: 'start', type: 'start', label: 'Start', config: {} },
        ...steps,
        { key: 'end', type: 'end', label: 'End', config: {} },
      ],
      edges,
      ...(inputs.length > 0 && { inputs }),
    };
    return this.approvals ? showExactly(document) : document;
  }
}

/** Let the approvals of a file show the exact words before a yes, where they
 * can (`exact-steps.ts`). */
function showExactly(document: DeveloperWorkflow): DeveloperWorkflow {
  const marked = markExact({
    schemaVersion: 6,
    id: '',
    name: document.name,
    nodes: document.nodes.map(({ key, type, config }) => ({
      id: key,
      type,
      position: { x: 0, y: 0 },
      config,
    })),
    edges: document.edges.map(({ from, to, label }, at) => ({
      id: String(at),
      source: from,
      target: to,
      ...(label !== undefined && { label }),
    })),
  });
  const exact = new Set(
    marked.nodes.filter(({ config }) => config.exact === true).map(({ id }) => id),
  );
  return {
    ...document,
    nodes: document.nodes.map((node) =>
      exact.has(node.key) ? { ...node, config: { ...node.config, exact: true } } : node,
    ),
  };
}

/** Options that the conversion looks at. */
const READ_OPTIONS = new Set([
  'systemMessage',
  'system',
  'includeLinkToWorkflow',
  'appendAttribution',
  'ignoreCase',
  'waitForSubWorkflow',
]);

/** The parameters of a node that n8n computes, as the person finds them there. */
function expressionsIn(parameters: Record<string, unknown>): string[] {
  const found = new Set<string>();
  // The file was checked for its size and depth when it was read.
  const queue = Object.values(parameters);
  for (let at = 0; at < queue.length; at++) {
    const value = queue[at];
    if (typeof value === 'string') {
      if (value.startsWith('='))
        for (const { text, inner } of expressionParts(value))
          if (inner !== undefined) found.add(shown(text));
    } else if (Array.isArray(value)) value.forEach((one: unknown) => queue.push(one));
    else if (isRecord(value)) Object.values(value).forEach((one) => queue.push(one));
  }
  return [...found];
}

/** The fields of a feed in n8n, and their names here. */
const FEED: [string, string][] = [
  ['title', 'title'],
  ['link', 'link'],
  ['isoDate', 'date'],
  ['pubDate', 'date'],
  ['creator', 'author'],
  ['author', 'author'],
  ['contentSnippet', 'summary'],
  ['content', 'summary'],
  ['guid', 'id'],
  ['id', 'id'],
];

const KEEPS = new Map<ConditionOp, DataTest>([
  ['equals', 'is'],
  ['notEquals', 'isNot'],
  ['contains', 'contains'],
  ['notContains', 'notContains'],
  ['greater', 'greater'],
  ['less', 'less'],
  ['greaterOrEqual', 'atLeast'],
  ['lessOrEqual', 'atMost'],
]);
const KEEPS_EMPTY = new Map<ConditionOp, DataTest>([
  ['equals', 'empty'],
  ['notEquals', 'notEmpty'],
]);

function modelOf({ parameters }: N8nFileNode): string {
  const model = parameters.model ?? parameters.modelId ?? parameters.modelName;
  const name =
    textOf(model) ||
    textOf(field(model, 'cachedResultName')) ||
    textOf(field(model, 'value'));
  return name.startsWith('=') ? '' : clip(name, 80);
}

const messagesText = (p: Record<string, unknown>): string => {
  const texts = [
    ...listOf(inside(p, 'messages', 'values')),
    ...listOf(inside(p, 'responses', 'values')),
    ...listOf(inside(p, 'messages', 'messageValues')),
  ]
    .map((one) => textOf(field(one, 'content')) || textOf(field(one, 'message')))
    .filter(Boolean);
  // One part with an expression makes the whole text one.
  return texts.some((text) => text.startsWith('='))
    ? `=${texts.map((text) => (text.startsWith('=') ? text.slice(1) : inert(text))).join('\n\n')}`
    : texts.join('\n\n');
};

/**
 * The words of an Execute Command node. A plain command is its words, and
 * anything that needs a shell stays `sh -c`. A leading `cd <dir> &&` becomes the
 * working folder of the step.
 */
function readCommand(command: string): { argv: string[]; workingDir?: string } {
  let rest = command.trim();
  let folder: { workingDir?: string } = {};
  const cd = /^cd\s+('[^']*'|"[^"]*"|[^\s&;|]+)\s*&&\s*/.exec(rest);
  if (cd?.[1] !== undefined) {
    const dir = shellTokens(cd[1]);
    const [name] = dir?.words ?? [];
    if (
      dir !== null &&
      !dir.shell &&
      dir.words.length === 1 &&
      name !== undefined &&
      !cd[1].includes('{{')
    ) {
      folder = { workingDir: name };
      rest = rest.slice(cd[0].length);
    }
  }
  if (rest === '') return { argv: [], ...folder };
  const tokens = shellTokens(rest);
  const first = tokens?.words[0] ?? '';
  return tokens !== null &&
    !tokens.shell &&
    first !== '' &&
    // `FOO=bar cmd` and shell builtins only work through a shell.
    !/^[A-Za-z_]\w*=/.test(first) &&
    !SHELL_WORDS.has(first)
    ? { argv: tokens.words, ...folder }
    : { argv: ['sh', '-c', rest], ...folder };
}

/** What is not the same, one line for each node or setting. */
const notesOf = (report: ImportReport): string[] =>
  report.lines
    .filter(
      ({ result, part, steps }) =>
        result !== 'same' || (part === 'node' && steps.length === 0),
    )
    .map((line) => `“${line.name}”: ${line.notes.join(' ')}`);

/** Text that the person wants to import. */
export interface Prepared {
  json: string;
  notes: string[];
  source: 'n8n' | 'orchevia';
  report?: ImportReport;
  /** Why this workflow of n8n cannot be imported. */
  problem?: string;
}

/**
 * Pasted import text, ready for Orchevia's own parsers: n8n workflow JSON is
 * converted to a Simple JSON document (with a report); anything else is
 * returned unchanged for the normal import to check. It does not throw.
 */
export function prepareImportText(text: string): Prepared {
  const own: Prepared = { json: text, notes: [], source: 'orchevia' };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return own;
  }
  if (!isN8nWorkflow(value)) return own;
  if (text.length > MAX_N8N_TEXT)
    return {
      ...own,
      source: 'n8n',
      problem:
        'This file is larger than 5 MB. Remove pinned data in n8n, or split the workflow, and export it again.',
    };
  try {
    const { document, notes, report } = fromN8n(value);
    return { json: JSON.stringify(document, null, 2), notes, source: 'n8n', report };
  } catch (error) {
    return { ...own, source: 'n8n', problem: errorMessage(error) };
  }
}
