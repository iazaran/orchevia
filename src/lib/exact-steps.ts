import type { OutsideKind } from './actions';
import { appActionChanges, appActionSaves } from './business-apps';
import { readingTool, shownReason } from './rehearsal';
import { isPublicationStep, type Workflow, type WorkflowNode } from './workflow';

/** What such a step does outside, or null (`sending.rs` `kind_of`, shared cases
 * in `src/test/outside-kinds.json`). What a program or an AI does is not here. */
export function outsideKind(node: WorkflowNode): OutsideKind | null {
  const { config } = node;
  // What an action of an app does is known, whatever the step says.
  if (node.type === 'http' && config.appAction !== undefined)
    return appActionChanges(config.appAction)
      ? 'web'
      : appActionSaves(config.appAction)
        ? 'file'
        : null;
  if (config.onlyReads === true) return null;
  switch (node.type) {
    case 'message':
      return config.draft === undefined ? 'message' : 'draft';
    case 'file':
      return shownReason(node, undefined) === null ? null : 'file';
    case 'http':
      return shownReason(node, undefined) === null ? null : 'web';
    case 'mcp':
      return config.publishes === true || !readingTool(config.mcpTool ?? '')
        ? 'app'
        : null;
    case 'github':
      switch (config.githubOp?.op) {
        case 'postComment':
        case 'commentIssue':
        case 'answerConversations':
          return 'comment';
        case 'createPr':
        case 'pushBranch':
        case 'askReview':
          return 'pullRequest';
        case 'runWorkflow':
          return 'job';
        default:
          return null;
      }
    default:
      return null;
  }
}

/** Whether an AI step sends or changes something by itself, so that nothing may
 * ask its AI a second time. */
export const actsByItself = (node: WorkflowNode): boolean =>
  node.config.onlyReads !== true && isPublicationStep(node);

/**
 * Whether this approval can show the words of a step after it. One behind which
 * an AI still writes the text cannot (`mark_exact`).
 */
export function showsExactly(workflow: Workflow, approval: string): boolean {
  const open = [approval];
  const known = new Set(open);
  for (let id = open.pop(); id !== undefined; id = open.pop())
    for (const edge of workflow.edges) {
      const next = workflow.nodes.find((node) => node.id === edge.target);
      if (edge.source !== id || next === undefined || known.has(next.id)) continue;
      known.add(next.id);
      if (outsideKind(next) !== null) return true;
      if (!['agent', 'approval', 'workflow'].includes(next.type)) open.push(next.id);
    }
  return false;
}

/** Let these approvals show the exact words, where they can and nobody said no. */
export function markExact(
  workflow: Workflow,
  only: (node: WorkflowNode) => boolean = () => true,
): Workflow {
  const marks = (node: WorkflowNode): boolean =>
    node.type === 'approval' &&
    node.config.exact === undefined &&
    only(node) &&
    showsExactly(workflow, node.id);
  if (!workflow.nodes.some(marks)) return workflow;
  return {
    ...workflow,
    nodes: workflow.nodes.map((node) =>
      marks(node) ? { ...node, config: { ...node.config, exact: true } } : node,
    ),
  };
}
