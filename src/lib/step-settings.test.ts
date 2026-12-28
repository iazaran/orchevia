import { expect, it } from 'vitest';
import { statusWords, stepsText } from './run-status';
import { changedSettings, nameForQuestion, workflowSettings } from './step-settings';
import { createEmptyWorkflow, type NodeConfig, type NodeKind } from './workflow';

const set = (type: NodeKind, config: NodeConfig): string[] =>
  changedSettings({ id: 'a', type, position: { x: 0, y: 0 }, config });

it('names what is set behind More settings, and nothing that is as usual', () => {
  expect(set('agent', { prompt: 'Write', agentProfileId: 'p' })).toEqual([]);
  expect(
    set('agent', {
      timeoutSecs: 60,
      retry: { maxAttempts: 3 },
      workingDir: '/a',
      includeMemory: false,
      contextRefs: ['b'],
      sessionGroup: 'writer',
      requiredTools: ['Read'],
      maxToolCalls: 5,
      publishes: true,
      onlyReads: true,
      maxVisits: 3,
    }),
  ).toEqual([
    'time limit',
    'try again',
    'folder',
    'no memory',
    'results of other steps',
    'one conversation',
    'tools',
    'limits for the AI',
    'publishes',
    'only reads',
    'up to 3 times',
  ]);
  // The folder of a command stands above. Opening a pull request publishes anyway.
  expect(set('command', { workingDir: '/a', maxVisits: 1 })).toEqual([]);
  expect(
    set('github', {
      githubOp: { op: 'postComment', number: 1, body: 'x' },
      publishes: true,
    }),
  ).toEqual([]);
  expect(
    set('github', {
      githubOp: { op: 'postComment', number: 1, body: 'x' },
      publishes: false,
    }),
  ).toEqual(['does not publish']);
  const workflow = createEmptyWorkflow('A');
  expect(workflowSettings(workflow)).toEqual([]);
  expect(
    workflowSettings({
      ...workflow,
      defaults: { branch: 'main', worktree: true, memory: 'Notes' },
      limits: { maxAgentAttempts: 3 },
    }),
  ).toEqual(['branch', 'own copy', 'memory', 'limits']);
  expect(
    workflowSettings({ ...workflow, defaults: { worktree: true, worktreeFresh: true } }),
  ).toEqual(['own copy', 'newest state']);
});

it('names a new question after its words, unless a step uses it', () => {
  const workflow = createEmptyWorkflow('A');
  const named = (label: string, name = 'input1', prompt = ''): string =>
    nameForQuestion(
      {
        ...workflow,
        inputs: [{ name: 'guestName' }, { name }],
        nodes: [{ id: 'a', type: 'agent', position: { x: 0, y: 0 }, config: { prompt } }],
      },
      { name, label },
    );
  expect(named('Which article should it read?')).toBe('whichArticleShouldIt');
  expect(named('Guest name')).toBe('guestName2');
  expect(named('Año')).toBe('ano');
  expect(named('')).toBe('input1');
  expect(named('客人')).toBe('input1');
  expect(named('Guest', 'guest')).toBe('guest');
  expect(named('Guest', 'input1', 'Write to {{input.input1}}')).toBe('input1');
});

it('says a state and a size in everyday words', () => {
  expect(['paused', 'succeeded', 'waited', ''].map(statusWords)).toEqual([
    'Waiting',
    'Succeeded',
    'Waited',
    '',
  ]);
  expect(stepsText([{ type: 'start' }, { type: 'agent' }, { type: 'end' }])).toBe(
    '1 step',
  );
  expect(stepsText([])).toBe('0 steps');
});
