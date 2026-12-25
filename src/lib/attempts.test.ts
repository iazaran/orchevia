import { expect, it } from 'vitest';
import { createDefaultProfile } from './agents';
import { attemptsOf, costOf, countAttempts, stepAttempts } from './attempts';
import { createEmptyWorkflow, type NodeConfig, type Workflow } from './workflow';

it('counts visits, retries and question rounds of a step', () => {
  expect(stepAttempts({})).toBe(1);
  expect(stepAttempts({ maxVisits: 3, retry: { maxAttempts: 2, delayMs: 0 } })).toBe(6);
  expect(stepAttempts({ askQuestions: true, maxQuestionRounds: 2 })).toBe(3);
  expect(stepAttempts({ askQuestions: false, maxQuestionRounds: 2 })).toBe(1);
  expect(stepAttempts({ maxVisits: 5000 })).toBe(100);
});

it('counts the AIs that check an answer, each with its own model', () => {
  const step = (config: NodeConfig): Workflow['nodes'][number] => ({
    id: 'a',
    type: 'agent',
    position: { x: 0, y: 0 },
    config: { agentProfileId: 'c', ...config },
  });
  const secondOpinion = { by: ['x', 'y'] };
  // The first AI answers and replies once. The others look twice.
  expect(attemptsOf(step({ secondOpinion }))).toEqual([
    { id: 'c', most: 2 },
    { id: 'x', most: 2 },
    { id: 'y', most: 2 },
  ]);
  const twice = { ...secondOpinion, rounds: 2 };
  expect(
    attemptsOf(step({ secondOpinion: twice, maxVisits: 3 })).map(({ most }) => most),
  ).toEqual([9, 9, 9]);
  // Nobody asks the AI of a step again that publishes by itself.
  expect(
    attemptsOf(step({ secondOpinion: twice, publishes: true })).map(({ most }) => most),
  ).toEqual([1, 1, 1]);
  const workflow = { ...createEmptyWorkflow('Two'), nodes: [step({ secondOpinion })] };
  const claude = { ...createDefaultProfile('claude'), id: 'c', model: 'opus' };
  const codex = { ...createDefaultProfile('codex'), id: 'x', model: 'gpt-6' };
  const { groups } = countAttempts(workflow, [claude, codex], () => undefined);
  expect(groups.map(({ attempts, model }) => [attempts, model?.name])).toEqual([
    [2, 'opus'],
    [2, 'gpt-6'],
    [2, undefined],
  ]);
});

it('counts the second choice of an AI, which gets the tries of the step again', () => {
  const claude = {
    ...createDefaultProfile('claude'),
    id: 'c',
    model: 'opus',
    secondChoice: 'x',
  };
  const codex = { ...createDefaultProfile('codex'), id: 'x', model: 'gpt-6' };
  const workflow = createEmptyWorkflow('Second');
  const count = (config: NodeConfig): ReturnType<typeof countAttempts> => {
    const position = { x: 0, y: 0 };
    const step = { id: 'a', type: 'agent' as const, position, config };
    return countAttempts(
      { ...workflow, nodes: [{ ...step, config: { agentProfileId: 'c', ...config } }] },
      [claude, codex],
      () => undefined,
    );
  };
  const retry = { maxAttempts: 3, delayMs: 0 };
  const both = count({ retry, secondOpinion: { by: ['c'] } });
  expect(both.seconds).toBe(true);
  // The first checks twice, answers and replies to its critic. When it does not
  // answer, the second does both.
  expect(both.groups.map(({ attempts, model }) => [attempts, model?.name])).toEqual([
    [6, 'opus'],
    [4, 'gpt-6'],
  ]);
  // Only one of them replies.
  expect(both.most).toBe(9);
  const alone = count({ retry, sessionGroup: 'g' });
  expect(alone).not.toHaveProperty('seconds');
  expect(alone.groups.map(({ attempts }) => attempts)).toEqual([3]);
  expect(alone.most).toBe(3);
});

it('groups AI steps by model and leaves unknown models apart', () => {
  const claude = { ...createDefaultProfile('claude'), id: 'c', model: 'opus' };
  const twin = { ...claude, id: 'c2' };
  const codex = { ...createDefaultProfile('codex'), id: 'x', model: ' ' };
  const workflow = createEmptyWorkflow('Groups');
  const add = (id: string, config: NodeConfig): void => {
    workflow.nodes.push({ id, type: 'agent', position: { x: 0, y: 0 }, config });
  };
  add('a', { agentProfileId: 'c', maxVisits: 2 });
  add('b', { agentProfileId: 'c2' });
  add('d', { agentProfileId: 'x' });
  add('e', { agentProfileId: 'gone' });
  expect(countAttempts(workflow, [claude, twin, codex], () => undefined)).toEqual({
    groups: [
      {
        workflowId: workflow.id,
        attempts: 3,
        model: { adapter: 'claude', name: 'opus' },
      },
      { workflowId: workflow.id, attempts: 2 },
    ],
    below: false,
    openList: false,
    most: 5,
  });
});

it('counts the AI steps of the workflows a step runs, for each item', () => {
  const flow = (id: string, nodes: [string, NodeConfig][]): Workflow => ({
    ...createEmptyWorkflow(id),
    id,
    nodes: nodes.map(([type, config], i) => ({
      id: String(i),
      type: type as 'agent',
      position: { x: 0, y: 0 },
      config,
    })),
  });
  const saved = [
    flow('deep', [['agent', { maxVisits: 2 }]]),
    flow('child', [
      ['agent', {}],
      ['workflow', { workflowId: 'deep', forEach: '{{input.files}}' }],
    ]),
    flow('quiet', [['command', { executable: 'ls' }]]),
  ];
  const count = (
    config: NodeConfig,
    inputs: Record<string, string> = {},
  ): { attempts: number; below: boolean; openList: boolean } => {
    const { groups, most, ...rest } = countAttempts(
      flow('top', [
        ['agent', {}],
        ['workflow', config],
      ]),
      [],
      (id) => saved.find((w) => w.id === id),
      inputs,
    );
    // Without a second choice both ways to count say the same.
    expect(groups.reduce((sum, g) => sum + g.attempts, 0)).toBe(most);
    return { attempts: most, ...rest };
  };
  const known = { below: true, openList: false };
  // One run: the child's own step, and one item of a list only it knows.
  expect(count({ workflowId: 'child' })).toEqual({
    attempts: 4,
    below: true,
    openList: true,
  });
  // The step gives the child its list, so its length is known.
  const files = { files: 'a\nb\nc' };
  expect(count({ workflowId: 'child', workflowInputs: files })).toEqual({
    attempts: 1 + 1 + 3 * 2,
    ...known,
  });
  const each = { workflowId: 'deep', forEach: '{{input.tickets}}', maxVisits: 2 };
  expect(count(each, { tickets: '["A-1","A-2"]' })).toEqual({
    attempts: 1 + 2 * 2 * 2,
    ...known,
  });
  expect(count(each, { tickets: ' ' })).toMatchObject({ attempts: 5, openList: true });
  expect(count({ workflowId: 'deep', forEach: '{{node.0.output}}' })).toMatchObject({
    openList: true,
  });
  // A default of the workflow below counts, unless the step gives another value.
  saved.push({
    ...flow('lines', [['workflow', { workflowId: 'deep', forEach: '{{input.files}}' }]]),
    inputs: [{ name: 'files', default: 'a\nb\nc' }],
  });
  const lines = (value?: string): ReturnType<typeof count> =>
    count({
      workflowId: 'lines',
      ...(value === undefined ? {} : { workflowInputs: { files: value } }),
    });
  expect(lines()).toEqual({ attempts: 1 + 3 * 2, ...known });
  expect(lines(' ')).toEqual({ attempts: 1 + 3 * 2, ...known });
  expect(lines('a\nb')).toEqual({ attempts: 1 + 2 * 2, ...known });
  expect(lines('{{node.0.output}}')).toEqual({
    attempts: 1 + 2,
    below: true,
    openList: true,
  });
  // Nothing to add: no AI step there, or no such workflow, or itself.
  for (const workflowId of ['quiet', 'gone', 'top'])
    expect(count({ workflowId, forEach: '{{node.0.output}}' })).toEqual({
      attempts: 1,
      below: false,
      openList: false,
    });
});

it('prices the cheapest and the most expensive attempts within the limit', () => {
  const groups = [
    { attempts: 2, range: { low: 1, high: 2, samples: 3 } },
    { attempts: 3, range: { low: 0.1, high: 0.5, samples: 3 } },
  ];
  const all = costOf(groups, 5);
  expect(all.low).toBeCloseTo(2.3);
  expect(all.high).toBeCloseTo(5.5);
  const some = costOf(groups, 3);
  expect(some.low).toBeCloseTo(0.3);
  expect(some.high).toBeCloseTo(4.5);
});
