import { expect, it } from 'vitest';
import { getsOtherValues } from './earlier';
import { createEmptyWorkflow, type Workflow } from './workflow';

it('sees that a workflow has another name when a step hands it on', () => {
  const child = createEmptyWorkflow('Child');
  const calls = (name: string, topic: string): Workflow => {
    const workflow = createEmptyWorkflow(name);
    workflow.nodes.push({
      id: 'call',
      type: 'workflow',
      position: { x: 0, y: 0 },
      config: { workflowId: child.id, workflowInputs: { topic } },
    });
    return workflow;
  };
  const other = (topic: string, name: string): boolean =>
    getsOtherValues(
      [calls('Letters', topic), child],
      [calls(name, topic), child],
      'call',
    );
  expect(other('{{workflow.name}}', 'Letters')).toBe(false);
  expect(other('{{workflow.name}}', 'Mails')).toBe(true);
  expect(other('plain', 'Mails')).toBe(false);
});

it('sees that a condition gives another answer', () => {
  const child = createEmptyWorkflow('Child');
  const calls = (name: string, topic: string, right = 'Letters'): Workflow => {
    const workflow = createEmptyWorkflow(name);
    const position = { x: 0, y: 0 };
    workflow.nodes.push(
      {
        id: 'check',
        type: 'condition',
        position,
        config: {
          condition: {
            logic: 'and',
            clauses: [{ left: 'workflow.name', op: 'equals', right }],
          },
        },
      },
      {
        id: 'call',
        type: 'workflow',
        position,
        config: { workflowId: child.id, workflowInputs: { topic } },
      },
    );
    return workflow;
  };
  const other = (topic: string, next: Workflow): boolean =>
    getsOtherValues([calls('Letters', topic), child], [next, child], 'call');
  for (const answer of ['{{node.check.output}}', '{{node.check}}']) {
    expect(other(answer, calls('Letters', answer))).toBe(false);
    expect(other(answer, calls('Mails', answer))).toBe(true);
    expect(other(answer, calls('Letters', answer, 'Mails'))).toBe(true);
  }
  // Nobody hands its answer on.
  expect(other('plain', calls('Mails', 'plain'))).toBe(false);
});
