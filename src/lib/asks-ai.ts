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
}

const AI_PROGRAMS = new Set([
  ...BUILTIN_ADAPTERS.map((adapter) => ADAPTERS[adapter].executable),
  ...CUSTOM_CLI_PRESETS.map((preset) => preset.executable),
]);
const SHELLS = new Set(['', 'bash', 'sh', 'zsh', 'dash']);

/** Whether a command starts an AI by itself, also as a line of its script. */
function startsAi({ type, config }: WorkflowNode): boolean {
  if (type !== 'command') return false;
  const program = programName(config.executable ?? '');
  if (AI_PROGRAMS.has(program)) return true;
  if (!SHELLS.has(program)) return false;
  return (config.args ?? [])
    .flatMap((script) => script.split(/[\n;|&()]+/))
    .some((line) => {
      const [first = ''] = line
        .trim()
        .split(/\s+/)
        .filter((word) => !/^\w+=/.test(word));
      return AI_PROGRAMS.has(programName(first)) && line.trim().includes(' ');
    });
}

const asksItself = (node: WorkflowNode): boolean =>
  node.type === 'agent' || startsAi(node);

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
    if (!all.some(asksItself)) continue;
    share.asking.push(node);
    if (!sure.has(node.id)) share.always = false;
    if (type === 'workflow' && (config.forEach ?? '').trim() !== '')
      share.lists.push(node);
    if (visitsOf(config) > 1) share.rounds.push(node);
    if (all.some((one) => opinionOn(one) !== null)) share.checked.push(node);
  }
  return share;
}
