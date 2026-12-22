import { describe, expect, it } from 'vitest';
import shared from '../test/publishing-commands.json';
import { workflowRisks } from './scheduler';
import {
  commandPublishes,
  createEmptyWorkflow,
  isPublicationStep,
  type WorkflowNode,
} from './workflow';

describe('publication steps', () => {
  it('agrees with the core on the shared command list', () => {
    for (const [exe = '', ...args] of shared.publishes)
      expect(commandPublishes(exe, args), [exe, ...args].join(' ')).toBe(true);
    for (const [exe = '', ...args] of shared.local)
      expect(commandPublishes(exe, args), [exe, ...args].join(' ')).toBe(false);
  });

  it('counts every way to publish as a remote write of an automation', () => {
    const remote = (step: Pick<WorkflowNode, 'type' | 'config'>): boolean => {
      const workflow = createEmptyWorkflow('Risks');
      workflow.nodes.push({ id: 'c', position: { x: 0, y: 0 }, ...step });
      return workflowRisks(workflow, []).includes('remoteWrite');
    };
    for (const [list, expected] of [
      [shared.publishes, true],
      [shared.local, false],
    ] as const)
      for (const [executable = '', ...args] of list)
        expect(remote({ type: 'command', config: { executable, args } })).toBe(expected);
    expect(remote({ type: 'mcp', config: { publishes: true } })).toBe(true);
    expect(remote({ type: 'mcp', config: {} })).toBe(false);
  });

  it('treats GitHub writes as publishing unless turned off', () => {
    const pr: WorkflowNode = {
      id: 'pr',
      type: 'github',
      position: { x: 0, y: 0 },
      config: { githubOp: { op: 'postComment', number: 1, body: 'x' } },
    };
    expect(isPublicationStep(pr)).toBe(true);
    expect(isPublicationStep({ ...pr, config: { ...pr.config, publishes: false } })).toBe(
      false,
    );
    expect(
      isPublicationStep({ ...pr, config: { githubOp: { op: 'prChecks', number: 1 } } }),
    ).toBe(false);
    expect(
      isPublicationStep({ ...pr, type: 'approval', config: { publishes: true } }),
    ).toBe(false);
    expect(
      isPublicationStep({
        ...pr,
        type: 'command',
        config: { executable: 'git', args: ['push'], publishes: true },
      }),
    ).toBe(true);
  });
});
