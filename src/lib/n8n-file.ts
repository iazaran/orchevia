/**
 * Reads a workflow file of n8n. The file comes from outside: it can be cut off,
 * very old or made to do harm. Nothing here follows it: names become keys of a
 * Map, never of an object, and what is too big or too deep is refused.
 */

/** The longest file, in characters. A big workflow has less than one million. */
export const MAX_N8N_TEXT = 5_000_000;
export const MAX_N8N_NODES = 500;
const MAX_LINKS = 5_000;
/** Deeper than any setting of n8n, and far from what a computer can take. */
const MAX_DEPTH = 100;
const MAX_VALUES = 1_000_000;
const MAX_NAME = 300;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** An own field, so `constructor` or `toString` of a file finds nothing. */
export const field = (value: unknown, name: string): unknown =>
  isRecord(value) && Object.hasOwn(value, name) ? value[name] : undefined;

/** A field below other fields. */
export const inside = (value: unknown, ...names: string[]): unknown =>
  names.reduce(field, value);

export const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

/** Why nobody should walk through this value, or null. Does not recurse. */
export function tooBig(value: unknown): string | null {
  let left = MAX_VALUES;
  const open: [unknown, number][] = [[value, 0]];
  for (let next = open.pop(); next !== undefined; next = open.pop()) {
    const [at, depth] = next;
    if (--left < 0) return 'This file has too many values.';
    if (at === null || typeof at !== 'object') continue;
    if (depth >= MAX_DEPTH) return 'This file has too many lists inside of each other.';
    for (const inner of Array.isArray(at) ? (at as unknown[]) : Object.values(at))
      open.push([inner, depth + 1]);
  }
  return null;
}

export interface N8nFileNode {
  name: string;
  type: string;
  version: number;
  parameters: Record<string, unknown>;
  disabled: boolean;
  onError: string;
  notes: string;
  /** How often n8n tries again, and the time between, in milliseconds. */
  retry: { tries: number; wait: number } | null;
  executeOnce: boolean;
  alwaysOutput: boolean;
  /** The kinds of its accounts and keys. The file never has the keys. */
  credentials: string[];
}

export interface Link {
  to: string;
  output: number;
  input: number;
}

export interface N8nFile {
  name: string;
  nodes: N8nFileNode[];
  byName: Map<string, N8nFileNode>;
  /** Main connections, in the order of the outputs. */
  out: Map<string, Link[]>;
  /** The nodes before each node, each once. */
  before: Map<string, string[]>;
  /** The parts of AI nodes: a model, a tool, a memory. */
  parts: Map<string, { name: string; kind: string }[]>;
  settings: Record<string, unknown>;
  remembers: boolean;
  pinned: Map<string, unknown[]>;
  active: boolean;
  /** Connections to nodes that are not in the file. */
  lost: string[];
}

/** True for n8n workflow JSON: `nodes` with n8n types and a `connections` map. */
export function isN8nWorkflow(value: unknown): boolean {
  if (!isRecord(field(value, 'connections'))) return false;
  return listOf(field(value, 'nodes')).some((node) =>
    /^(@n8n\/)?n8n-nodes-/.test(textOf(field(node, 'type'))),
  );
}

function readNode(value: unknown): N8nFileNode {
  const count = (name: string, usual: number): number => {
    const found = Number(field(value, name) ?? usual);
    return Number.isFinite(found) && found >= 0 ? found : usual;
  };
  const parameters = field(value, 'parameters');
  const credentials = field(value, 'credentials');
  const version = field(value, 'typeVersion');
  const old = field(value, 'continueOnFail') === true ? 'continueRegularOutput' : '';
  return {
    name: textOf(field(value, 'name')),
    type: textOf(field(value, 'type')),
    version: typeof version === 'number' ? version : 1,
    parameters: isRecord(parameters) ? parameters : {},
    disabled: field(value, 'disabled') === true,
    onError: textOf(field(value, 'onError')) || old,
    notes: textOf(field(value, 'notes')),
    retry:
      field(value, 'retryOnFail') === true
        ? { tries: count('maxTries', 3), wait: count('waitBetweenTries', 1000) }
        : null,
    executeOnce: field(value, 'executeOnce') === true,
    alwaysOutput: field(value, 'alwaysOutputData') === true,
    credentials: isRecord(credentials) ? Object.keys(credentials) : [],
  };
}

/** Throws with words for the person when the value is no workflow of n8n. */
export function readN8nFile(value: unknown): N8nFile {
  const big = tooBig(value);
  if (big !== null) throw new Error(`${big} Orchevia does not read it.`);
  if (!isN8nWorkflow(value))
    throw new Error('This is not n8n workflow JSON: expected "nodes" and "connections".');
  const all = listOf(field(value, 'nodes')).filter(isRecord);
  if (all.length > MAX_N8N_NODES)
    throw new Error(
      `This workflow has ${String(all.length)} nodes. Orchevia reads up to ${String(MAX_N8N_NODES)}. Split it into smaller workflows in n8n first.`,
    );
  const nodes = all.map(readNode);
  const byName = new Map<string, N8nFileNode>();
  for (const node of nodes) {
    if (node.name.length > MAX_NAME)
      throw new Error(
        `The name of a node is longer than ${String(MAX_NAME)} characters. Give it a shorter one in n8n.`,
      );
    if (byName.has(node.name))
      throw new Error(
        `Two nodes have the name "${node.name}". n8n connects nodes by their names, so nobody can tell which one is meant. Rename one in n8n and export the workflow again.`,
      );
    byName.set(node.name, node);
  }

  const out: N8nFile['out'] = new Map();
  const before: N8nFile['before'] = new Map();
  const parts: N8nFile['parts'] = new Map();
  const lost = new Set<string>();
  let count = 0;
  for (const [from, outputs] of Object.entries(field(value, 'connections') as object))
    for (const [kind, lists] of Object.entries(isRecord(outputs) ? outputs : {}))
      listOf(lists).forEach((list, output) => {
        for (const target of listOf(list)) {
          if (++count > MAX_LINKS)
            throw new Error(
              `This workflow has more than ${String(MAX_LINKS)} connections. Split it into smaller workflows in n8n first.`,
            );
          const to = textOf(field(target, 'node'));
          if (!byName.has(from) || !byName.has(to))
            lost.add(byName.has(from) ? to : from);
          else if (kind === 'main') {
            const input = Number(field(target, 'index') ?? 0);
            out.set(from, [...(out.get(from) ?? []), { to, output, input }]);
            const known = before.get(to) ?? [];
            if (!known.includes(from)) before.set(to, [...known, from]);
          } else parts.set(to, [...(parts.get(to) ?? []), { name: from, kind }]);
        }
      });

  const settings = field(value, 'settings');
  const memory = field(value, 'staticData');
  const pins = field(value, 'pinData');
  return {
    name: textOf(field(value, 'name')).trim(),
    nodes,
    byName,
    out,
    before,
    parts,
    settings: isRecord(settings) ? settings : {},
    remembers:
      (isRecord(memory) && Object.keys(memory).length > 0) ||
      (typeof memory === 'string' && memory.length > 2),
    pinned: new Map(
      Object.entries(isRecord(pins) ? pins : {}).flatMap(([name, items]) =>
        Array.isArray(items) && byName.has(name) ? [[name, items as unknown[]]] : [],
      ),
    ),
    active: field(value, 'active') === true,
    lost: [...lost],
  };
}

const NAMES = new Map([
  ['if', 'If'],
  ['noOp', 'No Operation'],
  ['set', 'Edit Fields (Set)'],
  ['httpRequest', 'HTTP Request'],
  ['rssFeedRead', 'RSS Read'],
  ['splitInBatches', 'Loop Over Items'],
  ['emailReadImap', 'Email Trigger (IMAP)'],
  ['emailSend', 'Send Email'],
  ['executeWorkflow', 'Execute Sub-workflow'],
  ['executeWorkflowTrigger', 'When Executed by Another Workflow'],
  ['stickyNote', 'Sticky Note'],
  ['agent', 'AI Agent'],
  ['chainLlm', 'Basic LLM Chain'],
  ['openAi', 'OpenAI'],
  ['lmChatOpenAi', 'OpenAI Chat Model'],
  ['lmChatAnthropic', 'Anthropic Chat Model'],
  ['lmChatGoogleGemini', 'Google Gemini Chat Model'],
  ['lmChatOllama', 'Ollama Chat Model'],
  ['memoryBufferWindow', 'Simple Memory'],
  ['readWriteFile', 'Read/Write Files from Disk'],
  ['ssh', 'SSH'],
  ['html', 'HTML'],
  ['xml', 'XML'],
  ['github', 'GitHub'],
  ['googleGemini', 'Google Gemini'],
]);

/** The part of a type after its package. */
export const shortType = (type: string): string =>
  type.replace(/^(@n8n\/)?n8n-nodes-(base|langchain)\./, '');

/** Whether the node comes from n8n itself. Others are made by anybody. */
export const isOwnNode = (type: string): boolean =>
  /^(?:n8n-nodes-base|@n8n\/n8n-nodes-langchain)\./.test(type);

/** The kind of a node as a person reads it: `googleSheets` as "Google Sheets". */
export function kindName(type: string): string {
  const short = shortType(type);
  if (!isOwnNode(type)) return type.slice(0, 100);
  return (
    NAMES.get(short) ??
    short
      .replace(/([a-z\d])([A-Z])/g, '$1 $2')
      .replace(/^./, (first) => first.toUpperCase())
      .slice(0, 100)
  );
}
