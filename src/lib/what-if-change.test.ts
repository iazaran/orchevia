import { describe, expect, it } from 'vitest';
import cases from '../test/what-if-changes.json';
import { applyChange, outsideSteps, type Change } from './what-if-change';
import type { AgentProfile } from './agents';
import type { Workflow, WorkflowNode } from './workflow';

const workflows = cases.workflows as unknown as Record<string, Workflow>;
const ais = cases.ais as AgentProfile[];

/** What Rust fills in when it reads a step. */
const filled = (node: unknown): unknown => {
  const one = node as WorkflowNode;
  return {
    ...one,
    config: { args: [], extendOnOutput: false, ...one.config },
  };
};

describe('the changes of "What if"', () => {
  it.each(cases.cases.map((one) => [one.name, one] as const))('%s', (_, one) => {
    const workflow = workflows[one.workflow] as Workflow;
    const before = JSON.stringify(workflow);
    const change = one.change as Change;
    if ('error' in one) {
      expect(() => applyChange(workflow, change, ais)).toThrow(one.error);
      return;
    }
    const next = applyChange(workflow, change, ais);
    expect(next.nodes.map((node) => node.id)).toEqual(one.ids);
    expect(
      next.edges.map((edge) =>
        `${edge.id} ${edge.source} ${edge.target} ${edge.label ?? ''}`.trim(),
      ),
    ).toEqual(one.edges);
    for (const [id, node] of Object.entries('nodes' in one ? (one.nodes ?? {}) : {}))
      expect(filled(next.nodes.find((found) => found.id === id))).toEqual(filled(node));
    expect(JSON.stringify(workflow)).toBe(before);
  });

  it('sees what goes out without anybody looking', () => {
    const line = workflows.line as Workflow;
    const none = (): undefined => undefined;
    expect(outsideSteps(line, none)).toEqual([
      { workflowId: 'line', stepId: 'send', looked: true },
    ]);
    const open = applyChange(line, { kind: 'removeApproval', stepId: 'ok' }, ais);
    expect(outsideSteps(open, none)[0]?.looked).toBe(false);
  });
});
