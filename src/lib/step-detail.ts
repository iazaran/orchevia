/** What a step does, in one line: on the map, and in the plan. */
import { fileText } from './file-step';
import { gitText, githubText } from './git-words';
import { conditionText, readableText } from './plain-condition';
import { dataChangeText, waitText, webStepText } from './plain-steps';
import { missingIn } from './unfinished';
import { commandArgv, type Workflow, type WorkflowNode } from './workflow';

type Named = readonly { id: string; name: string }[];

export function stepDetail(
  workflow: Workflow,
  node: WorkflowNode,
  workflows: Named,
): string {
  const text = readableText(workflow, detailOf(workflow, node, workflows));
  // Two lines of the card. The whole text is in the panel.
  return text.length > 160 ? `${text.slice(0, 160)}…` : text;
}

function detailOf(workflow: Workflow, n: WorkflowNode, workflows: Named): string {
  if (missingIn(n) !== undefined) return 'Not finished yet';
  if (n.type === 'command') return commandArgv(n.config).join(' ').trim();
  if (n.type === 'approval') return n.config.message ?? 'Waits for your yes';
  if (n.type === 'agent') {
    return (n.config.prompt ?? '').trim().split('\n')[0] ?? '';
  }
  if (n.type === 'condition' && n.config.condition !== undefined) {
    return conditionText(workflow, n.config.condition);
  }
  if (n.type === 'git') return gitText(n.config.gitOp);
  if (n.type === 'github') return githubText(n.config.githubOp);
  if (n.type === 'ticket') return (n.config.ticketKey ?? '').split('\n')[0] ?? '';
  if (n.type === 'mcp') return (n.config.mcpTool ?? '').split('\n')[0] ?? '';
  if (n.type === 'http') return webStepText(n.config);
  if (n.type === 'data') return dataChangeText(n.config.data);
  if (n.type === 'wait') return waitText(n.config.waitSecs ?? 0);
  if (n.type === 'file') return fileText(n.config.file);
  if (n.type === 'message') return (n.config.message ?? '').split('\n')[0] ?? '';
  if (n.type === 'workflow') {
    const target = workflows.find((w) => w.id === n.config.workflowId)?.name;
    const each = n.config.forEach === undefined ? '' : ' · for each item';
    return `${target ?? 'No workflow chosen'}${each}`;
  }
  return '';
}
