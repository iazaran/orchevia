/**
 * Which steps of a workflow ask an AI each time it runs, and what the others
 * send or fetch. It is read from the steps, never from what an AI says of them.
 */
import { ADAPTERS, BUILTIN_ADAPTERS, CUSTOM_CLI_PRESETS } from './agents';
import { visitsOf } from './attempts';
import type { McpServerConfig } from './integrations';
import { nestedBelow, type WorkflowLookup } from './nested';
import { conflictOf } from './private-mode';
import { opinionOn } from './second-opinion';
import { shellCalls } from './shell-text';
import {
  classifyEdgeLabel,
  commandPublishes,
  programName,
  realSteps,
  type Workflow,
  type WorkflowNode,
} from './workflow';

export interface AiShare {
  /** All steps, without start and end. */
  total: number;
  asking: WorkflowNode[];
  /** Every run comes to all of them. */
  always: boolean;
  /** Those that ask more than once: for each entry of a list, in each round, and
   * for another AI that checks the answer. */
  lists: WorkflowNode[];
  rounds: WorkflowNode[];
  checked: WorkflowNode[];
  /** Steps that run a workflow which is not chosen or not here. */
  open: WorkflowNode[];
  /** Steps that send or fetch something without an AI. */
  outside: WorkflowNode[];
  /** Steps of which nobody can see whether they do. */
  perhaps: WorkflowNode[];
  /** Commands of which nobody can see whether they start an AI. */
  unclear: WorkflowNode[];
}

const AI_PROGRAMS = new Set([
  ...BUILTIN_ADAPTERS.map((adapter) => ADAPTERS[adapter].executable),
  ...CUSTOM_CLI_PRESETS.map((preset) => preset.executable),
]);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash']);
/** Programs that fetch another one from npm and start it, with its name there. */
const FETCHERS = new Set(['npx', 'bunx', 'pnpx']);
const PACKAGES = new Map([
  ['@openai/codex', 'codex'],
  ['@anthropic-ai/claude-code', 'claude'],
  ['@google/gemini-cli', 'gemini'],
  ['@github/copilot', 'copilot'],
  ['opencode-ai', 'opencode'],
]);
/** An AI program that only tells about itself, or is set up. */
const NO_QUESTION =
  /^(?:version|help|login|logout|auth|update|upgrade|doctor|mcp|config|completion)$/;
/** A script in a script in a script. */
const DEEPEST = 5;

const asked = (args: readonly (string | null)[]): boolean =>
  !NO_QUESTION.test(args[0] ?? '') &&
  !args.some((arg) => arg === '--help' || arg === '--version') &&
  !(args.length === 1 && /^-[vVh]$/.test(args[0] ?? ''));

function startedAi(
  executable: string,
  args: readonly (string | null)[],
  depth: number,
): 'yes' | 'no' | 'unclear' {
  const program = programName(executable);
  if (AI_PROGRAMS.has(program)) return asked(args) ? 'yes' : 'no';
  if (FETCHERS.has(program)) {
    const at = args.findIndex((arg) => arg !== null && !arg.startsWith('-'));
    const name = (args[at] ?? '').replace(/(.)@[^@/]*$/, '$1');
    const fetched = PACKAGES.get(name) ?? name;
    return AI_PROGRAMS.has(fetched) && asked(args.slice(at + 1)) ? 'yes' : 'no';
  }
  if (!SHELLS.has(program)) return 'no';
  const text = args.findIndex((arg) => /^-[a-zA-Z]*c$/.test(arg ?? ''));
  const script = text < 0 ? undefined : args[text + 1];
  // A file with commands, or a text that comes from somewhere else.
  if (typeof script !== 'string' || depth > DEEPEST)
    return args.length > 0 ? 'unclear' : 'no';
  return inScript(script, depth + 1);
}

function inScript(script: string, depth: number): 'yes' | 'no' | 'unclear' {
  const { calls, unsure } = shellCalls(script);
  const all = calls.map(({ name, args }) =>
    name === null ? 'no' : startedAi(name, args, depth),
  );
  if (all.includes('yes')) return 'yes';
  return unsure || all.includes('unclear') ? 'unclear' : 'no';
}

/** Whether a command starts an AI by itself, also as a line of its script or
 * through another program such as `env`. */
function startsAi({ type, config }: WorkflowNode): 'yes' | 'no' | 'unclear' {
  if (type !== 'command') return 'no';
  const { executable = '', args = [], scriptFile = '' } = config;
  if (scriptFile.trim() !== '') return 'unclear';
  if (executable.trim() === '') return 'no';
  // As one line of a shell, which knows the programs that start others.
  const words = [executable.trim(), ...args].map((word) =>
    /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", String.raw`'\''`)}'`,
  );
  return inScript(words.join(' '), 0);
}

const asksItself = (node: WorkflowNode): boolean =>
  node.type === 'agent' || startsAi(node) === 'yes';

/** Whether a step without AI works with something outside of this computer. */
function leaves(
  node: WorkflowNode,
  servers: readonly McpServerConfig[],
): 'yes' | 'perhaps' | 'no' {
  const { type, config } = node;
  if (type === 'agent') return 'no';
  if (
    type === 'command' &&
    (config.publishes === true ||
      commandPublishes(config.executable ?? '', config.args ?? []))
  )
    return 'yes';
  const server = servers.find(({ id }) => id === config.mcpServerId);
  const conflict = conflictOf({ mayLeave: 'local' }, node, undefined, server);
  if (conflict === null) return 'no';
  return conflict.code === 'local-step-outside' ? 'yes' : 'perhaps';
}

/** The steps that a run comes to whatever a condition says. */
function onEveryWay({ nodes, edges }: Workflow): Set<string> {
  const reached = new Set(nodes.filter((n) => n.type === 'start').map((n) => n.id));
  // A set also gives what is added on the way.
  for (const id of reached)
    for (const { source, target, label } of edges)
      if (source === id && classifyEdgeLabel(label) === 'success') reached.add(target);
  return reached;
}

export function aiShare(
  workflow: Workflow,
  find: WorkflowLookup,
  servers: readonly McpServerConfig[],
): AiShare {
  const share: AiShare = {
    total: 0,
    asking: [],
    always: true,
    lists: [],
    rounds: [],
    checked: [],
    open: [],
    outside: [],
    perhaps: [],
    unclear: [],
  };
  const sure = onEveryWay(workflow);
  for (const node of realSteps(workflow)) {
    share.total += 1;
    const { config, type } = node;
    const below = [...nestedBelow({ ...workflow, nodes: [node] }, find).values()];
    const all = [node, ...below.flatMap((one) => one.nodes)];
    if (
      all.some(
        (one) => one.type === 'workflow' && !find(one.config.workflowId?.trim() ?? ''),
      )
    )
      share.open.push(node);
    const ways = all.map((one) => leaves(one, servers));
    if (ways.includes('yes')) share.outside.push(node);
    else if (ways.includes('perhaps')) share.perhaps.push(node);
    if (!all.some(asksItself)) {
      if (all.some((one) => startsAi(one) === 'unclear')) share.unclear.push(node);
      continue;
    }
    share.asking.push(node);
    if (!sure.has(node.id)) share.always = false;
    if (type === 'workflow' && (config.forEach ?? '').trim() !== '')
      share.lists.push(node);
    if (visitsOf(config) > 1) share.rounds.push(node);
    if (all.some((one) => opinionOn(one) !== null)) share.checked.push(node);
  }
  return share;
}
