/** Which of the rarely used settings a step has, for the line that hides them. */
import {
  isPublicationStep,
  type Workflow,
  type WorkflowInput,
  type WorkflowNode,
} from './workflow';

export function changedSettings(node: WorkflowNode): string[] {
  const { config } = node;
  const { publishes: _was, ...rest } = config;
  const all: [boolean, string][] = [
    [config.timeoutSecs !== undefined || config.extendOnOutput === true, 'time limit'],
    [config.retry !== undefined, 'try again'],
    // A command shows its folder above.
    [node.type === 'agent' && config.workingDir !== undefined, 'folder'],
    [config.includeMemory === false, 'no memory'],
    [(config.contextRefs?.length ?? 0) > 0, 'results of other steps'],
    [config.sessionGroup !== undefined, 'one conversation'],
    [config.language !== undefined, 'language'],
    [(config.requiredTools?.length ?? 0) > 0, 'tools'],
    [
      config.maxToolCalls !== undefined || config.maxSubagents !== undefined,
      'limits for the AI',
    ],
    [
      config.publishes !== undefined &&
        isPublicationStep(node) !== isPublicationStep({ ...node, config: rest }),
      config.publishes === true ? 'publishes' : 'does not publish',
    ],
    [config.onlyReads === true, 'only reads'],
    [config.staysLocal === true, 'stays on this computer'],
    [(config.maxVisits ?? 1) > 1, `up to ${String(config.maxVisits)} times`],
  ];
  return all.filter(([set]) => set).map(([, name]) => name);
}

export function workflowSettings({ defaults, limits }: Workflow): string[] {
  const all: [boolean, string][] = [
    [(defaults?.branch ?? '').trim() !== '', 'branch'],
    [defaults?.worktree === true, 'own copy'],
    [defaults?.worktreeFresh === true, 'newest state'],
    [(defaults?.memory ?? '').trim() !== '', 'memory'],
    [
      Object.entries(limits ?? {}).some(
        ([name, value]) => name !== 'privacy' && value !== undefined,
      ),
      'limits',
    ],
  ];
  return all.filter(([set]) => set).map(([, name]) => name);
}

/**
 * A new question is called `input1`. Once it has words, it gets a name from
 * them, as long as no step uses the old one.
 */
export function nameForQuestion(workflow: Workflow, input: WorkflowInput): string {
  if (!/^input\d+$/.test(input.name)) return input.name;
  const words = (input.label ?? '')
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9 ]/g, '')
    .trim()
    .split(/ +/)
    .slice(0, 4);
  const name = words
    .map((word, i) =>
      i === 0
        ? word.toLowerCase()
        : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase(),
    )
    .join('')
    .slice(0, 40);
  if (!/^[a-z]/.test(name)) return input.name;
  const used = JSON.stringify([workflow.nodes, workflow.defaults]);
  if (used.includes(`input.${input.name}`)) return input.name;
  const taken = new Set((workflow.inputs ?? []).map((one) => one.name));
  if (!taken.has(name)) return name;
  let n = 2;
  while (taken.has(`${name}${String(n)}`)) n += 1;
  return `${name}${String(n)}`;
}
