import { renderPromptLenient, renderPromptStrict } from './agents';
import { waitText } from './plain-steps';
import { noAnswer, type Rehearsed, type ShownReason } from './rehearsal';
import { stepLabel } from './run-report';
import { webRequestAddress, webRequestJson } from './web-request';
import type { Workflow, WorkflowNode } from './workflow';

type Vars = Record<string, string>;

const strict = (text: string | undefined, vars: Vars): string => {
  const result = renderPromptStrict(text ?? '', vars);
  if ('error' in result) throw new Error(result.error);
  return result.rendered;
};

function would(
  workflow: Workflow,
  node: WorkflowNode,
  vars: Vars,
  command: string,
): { what: string; text: string } {
  const { config } = node;
  switch (node.type) {
    case 'wait':
      return { what: `Wait ${waitText(config.waitSecs ?? 0)}`, text: '' };
    case 'approval':
      return {
        what: 'Ask you before it goes on',
        text: renderPromptLenient(config.message ?? '', vars),
      };
    case 'message': {
      const text = strict(config.message, vars).trim();
      if (text === '') throw new Error('The message is empty, so it would not be sent.');
      const title =
        strict(config.subject, vars).trim().replace(/\s+/g, ' ') || workflow.name;
      const place = (config.sendTo ?? '') === '' ? ' and every service that is on' : '';
      return { what: `Send “${title}” to your Inbox${place}`, text };
    }
    case 'http': {
      const request = config.http ?? { url: '' };
      const body = request.body;
      const text =
        body === undefined
          ? ''
          : body.type === 'json'
            ? webRequestJson(body.text, vars)
            : body.type === 'text'
              ? strict(body.text, vars)
              : body.fields
                  .map((field) => `${field.name.trim()}: ${strict(field.value, vars)}`)
                  .join('\n');
      const method = (request.method ?? 'get').toUpperCase();
      return { what: `${method} ${webRequestAddress(request, vars)}`, text };
    }
    case 'command':
      return { what: 'Run a command', text: command };
    case 'mcp':
      return {
        what: `Use “${config.mcpTool ?? ''}” of ${config.mcpServerId ?? 'an app'}`,
        text: Object.entries(config.mcpArgs ?? {})
          .map(([name, value]) => `${name}: ${strict(value, vars)}`)
          .sort()
          .join('\n'),
      };
    case 'git':
      return { what: 'Change the repository', text: config.gitOp?.op ?? '' };
    case 'github':
      return { what: 'Write on GitHub', text: config.githubOp?.op ?? '' };
    case 'agent':
      return { what: 'Ask the AI', text: renderPromptLenient(config.prompt ?? '', vars) };
    default:
      return { what: 'Work on a list', text: '' };
  }
}

/** What the preview records for a step that a rehearsal only shows. */
export function mockShownStep(
  workflow: Workflow,
  node: WorkflowNode,
  reason: ShownReason,
  vars: Vars,
  command: string,
): { answer: string; about: { rehearsed: Rehearsed; notDispatched: true } } {
  const { what, text } = would(workflow, node, vars, command);
  const unknown = !['message', 'wait', 'approval'].includes(node.type);
  return {
    answer: unknown
      ? noAnswer(stepLabel(node.id, node.label))
      : node.type === 'message'
        ? text
        : '',
    about: { rehearsed: { reason, what, text, unknown }, notDispatched: true },
  };
}
