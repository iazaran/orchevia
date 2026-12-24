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
