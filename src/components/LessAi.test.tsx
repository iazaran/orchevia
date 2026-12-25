import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProfile } from '../lib/agents';
import { __setMockBackendForTests, getBackend } from '../lib/backend';
import type { Trial } from '../lib/examples';
import { withoutAi } from '../lib/less-ai';
import { answersIn } from '../lib/past-answers';
import type { StoredNodeResult, StoredRun, Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { CompareAis } from './CompareAis';
import { LessAi, LessAiFinder } from './LessAi';

const at = { x: 0, y: 0 };
const PROMPT = 'Sort these names. {{input.names}}';
const flow = (profile: string): Workflow => ({
  schemaVersion: 6,
  id: 'names',
  name: 'Names',
  inputs: [{ name: 'names', required: true }],
  nodes: [
    { id: 'start', type: 'start', position: at, config: {} },
    {
      id: 'think',
      type: 'agent',
      label: 'Sort them',
      position: at,
      config: { agentProfileId: profile, prompt: PROMPT },
    },
    {
      id: 'tell',
      type: 'message',
      position: at,
      config: { message: '{{node.think.output}}', sendTo: 'inbox' },
    },
    { id: 'end', type: 'end', position: at, config: {} },
  ],
  edges: [
    { id: 'a', source: 'start', target: 'think' },
    { id: 'b', source: 'think', target: 'tell' },
    { id: 'c', source: 'tell', target: 'end' },
  ],
});
const lists = [
  'Dee\nAda\nCy',
  'Fay\nBo\nEli',
  'Gus\nIda\nHal',
  'Kim\nJo\nLee',
  'Ola\nMia\nNed',
  'Roy\nPia\nQuin',
  'Uma\nSue\nTom',
];
const sorted = (list: string): string => list.split('\n').sort().join('\n');

let workflow: Workflow;
/** Past runs in which the AI answered like this. */
const history = (answer: (list: string) => string): void => {
  const backend = getBackend();
  const runs = lists.map((names, index): StoredRun => ({
    id: `r${String(index)}`,
    workflowId: 'names',
    status: 'succeeded',
    inputs: { names },
    startedAt: new Date(Date.now() - (index + 1) * 3_600_000).toISOString(),
  }));
  vi.spyOn(backend, 'searchRuns').mockResolvedValue(runs);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue(workflow);
  vi.spyOn(backend, 'getRunResults').mockImplementation((id) =>
    Promise.resolve([
      {
        id: 1,
        runId: id,
        nodeId: 'think',
        visit: 1,
        status: 'succeeded',
        stdout: answer(lists[Number(id.slice(1))] ?? ''),
        stderr: '',
        durationMs: 7_000,
        startedAt: new Date(Date.now() - 3_600_000).toISOString(),
        finishedAt: new Date(Date.now() - 3_593_000).toISOString(),
        structuredJson: '{"agentUsage":{"reported_cost_usd":0.01}}',
      } as StoredNodeResult,
    ]),
  );
};

beforeEach(async () => {
  vi.restoreAllMocks();
  localStorage.clear();
  __setMockBackendForTests();
  const backend = getBackend();
  const { id } = await backend.saveAgentProfile(createDefaultProfile('claude'));
  workflow = flow(id);
  await backend.saveWorkflow(workflow);
  const [workflows, profiles, aiMarks] = [
    await backend.listWorkflows(),
    await backend.listAgentProfiles(),
    await backend.aiMarks(),
  ];
  act(() => useAppStore.setState({ workflows, profiles, aiMarks, pendingIntent: null }));
});

describe('steps that need no AI', () => {
  it('shows the rule, what it was tried on, and changes the step on a click', async () => {
    history(sorted);
    const onUse = vi.fn((_: Workflow) => Promise.resolve(true));
    render(<LessAi workflow={workflow} stepId="think" onUse={onUse} onClose={vi.fn()} />);
    const box = screen.getByRole('dialog', { name: 'Does this step need an AI?' });
    expect(await within(box).findByText('Sorts them, from A to Z.')).toBeInTheDocument();
    expect(within(box).getByText('all the same as from the AI')).toBeInTheDocument();
    expect(
      within(box).getByText(/gave 7 answers here, usually in 7/),
    ).toBeInTheDocument();
    expect(onUse).not.toHaveBeenCalled();
    fireEvent.click(within(box).getByRole('button', { name: 'Use the step without AI' }));
    expect(await within(box).findByText(/works without an AI from/)).toBeInTheDocument();
    const changed = onUse.mock.calls[0]?.[0];
    expect(changed?.nodes[1]).toMatchObject({ id: 'think', type: 'data' });
    expect(changed?.edges).toEqual(workflow.edges);
    fireEvent.click(within(box).getByRole('button', { name: 'Put the AI back' }));
    await waitFor(() => expect(onUse).toHaveBeenLastCalledWith(workflow));
  });

  it('says that an AI is right when no rule fits', async () => {
    const words = ['blue', 'tall', 'no', 'why', 'sun', 'ten', 'far'];
    history((list) => words[lists.indexOf(list)] ?? '');
    render(
      <LessAi workflow={workflow} stepId="think" onUse={vi.fn()} onClose={vi.fn()} />,
    );
    expect(await screen.findByText(/so an AI is right here/)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Use the step without AI' }),
    ).not.toBeInTheDocument();
  });

  it('never takes a check or a second opinion away', async () => {
    history(sorted);
    const guarded = (config: object): Workflow => ({
      ...workflow,
      nodes: workflow.nodes.map((node) =>
        node.id === 'think' ? { ...node, config: { ...node.config, ...config } } : node,
      ),
    });
    const check = { says: 'No discount.', test: { kind: 'without', words: ['off'] } };
    for (const [config, why] of [
      [{ checks: [check] }, /has a check of yours, and only an AI step can have one/],
      [{ checks: [check, { ...check, off: true }] }, /has checks of yours, and only/],
      [{ secondOpinion: { by: [] } }, /Another AI checks the answers of this step/],
    ] as const) {
      const { unmount } = render(
        <LessAi
          workflow={guarded(config)}
          stepId="think"
          onUse={vi.fn()}
          onClose={vi.fn()}
        />,
      );
      expect(await screen.findByText(why)).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Use the step without AI' }),
      ).not.toBeInTheDocument();
      unmount();
    }
    const [stored] = useAppStore.getState().workflows;
    if (stored === undefined) throw new Error('no workflow');
    act(() =>
      useAppStore.setState({
        workflows: [{ ...stored, definition: guarded({ checks: [check] }) }],
      }),
    );
    render(<LessAiFinder />);
    fireEvent.click(screen.getByRole('button', { name: 'Look for them' }));
    expect(await screen.findByText(/No such step found/)).toBeInTheDocument();
  });

  it('finds such steps in all workflows and opens the right one', async () => {
    history(sorted);
    render(<LessAiFinder />);
    fireEvent.click(screen.getByRole('button', { name: 'Look for them' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Look at it' }));
    expect(useAppStore.getState()).toMatchObject({
      view: 'workflows',
      activeWorkflowId: 'names',
      pendingIntent: { kind: 'lessAi', stepId: 'think' },
    });
  });

  it('compares the rule on an example and puts it into the workflow', async () => {
    const backend = getBackend();
    const examples: string[] = [];
    // Fewer than three are too few for advice.
    for (const names of lists.slice(0, 3)) {
      const { runId } = await backend.runWorkflow('names', { names });
      await vi.waitFor(
        async () => expect((await backend.getRun(runId))?.status).toBe('succeeded'),
        { timeout: 10_000 },
      );
      const example = await backend.keepExample(runId);
      const text = sorted(names);
      const actions = example.expected.actions.map((one) => ({ ...one, text }));
      await backend.saveExample({ ...example, expected: { text, actions } });
      examples.push(example.id);
    }
    history(sorted);
    const onUse = vi.fn((_: Workflow) => Promise.resolve(true));
    render(
      <CompareAis
        workflow={workflow}
        examples={examples}
        onUse={onUse}
        onClose={vi.fn()}
      />,
    );
    const rule = await screen.findByRole('checkbox', { name: /^A step without AI/ });
    expect(rule).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Compare on 3 examples' }));
    // The AI of the browser preview only repeats its task.
    for (let left = examples.length; left > 0; left -= 1) {
      const judge = await screen.findByRole(
        'region',
        { name: 'Decide about an answer' },
        { timeout: 5_000 },
      );
      const text = judge.textContent;
      fireEvent.click(within(judge).getByRole('button', { name: 'Worse' }));
      await waitFor(() =>
        expect(judge.isConnected && judge.textContent === text).toBe(false),
      );
    }
    const row = await screen.findByRole('rowheader', { name: /^A step without AI/ });
    expect(row).toHaveTextContent('no AI in this step');
    fireEvent.click(await screen.findByRole('button', { name: 'Use the rule' }));
    await waitFor(() => expect(onUse).toHaveBeenCalled());
    expect(onUse.mock.calls[0]?.[0].nodes[1]).toMatchObject({
      type: 'data',
      config: { data: { changes: [{ op: 'sort' }] } },
    });
  });

  it('suggests a rule that does as well, but not for a step with a check', async () => {
    const answer = { text: 'Ada', actions: [] };
    const trial = (name: string, rule: boolean): Trial => ({
      id: name,
      workflowId: 'names',
      workflow: rule
        ? withoutAi(workflow, 'think', {
            source: '{{input.names}}',
            changes: [{ op: 'sort' }],
          })
        : workflow,
      allowed: { ask: true, read: false },
      contender: { group: 'g', name, steps: ['think'], ...(rule && { rule }) },
      state: 'done',
      createdAt: '2026-12-24T10:00:00Z',
      cases: ['x', 'y', 'z'].map((id) => ({
        exampleId: id,
        name: id,
        then: answer,
        now: answer,
        verdict: 'same',
        changes: [],
        stored: [],
        asked: [],
        costUsd: 0,
        unknownCosts: 0,
        durationMs: 0,
        work: { answers: 1, costUsd: 0.4, unknownCosts: 0, durationMs: 2_000 },
      })),
    });
    history(() => 'no rule');
    vi.spyOn(getBackend(), 'listTrials').mockResolvedValue([
      trial('Claude', false),
      trial('A step without AI', true),
    ]);
    const { unmount } = render(
      <CompareAis
        workflow={workflow}
        examples={['x', 'y', 'z']}
        onUse={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(await screen.findByText('A step without AI would do')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use the rule' })).toBeEnabled();
    unmount();

    const checked: Workflow = {
      ...workflow,
      nodes: workflow.nodes.map((node) =>
        node.id === 'think'
          ? {
              ...node,
              config: {
                ...node.config,
                checks: [{ says: 'Short.', test: { kind: 'atMost', count: 9 } }],
              },
            }
          : node,
      ),
    };
    render(
      <CompareAis
        workflow={checked}
        examples={['x', 'y', 'z']}
        onUse={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(await screen.findByText('No reason to change')).toBeInTheDocument();
    expect(screen.getByText(/^No other AI did as well/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use the rule' })).toBeNull();
    cleanup();

    // Another AI does as well. An answer of the rule that nobody judged does not
    // hide that, and nobody is asked about it.
    const cheap = trial('Small AI', false);
    const open = trial('A step without AI', true);
    vi.spyOn(getBackend(), 'listTrials').mockResolvedValue([
      trial('Claude', false),
      {
        ...cheap,
        contender: { group: 'g', name: 'Small AI', steps: ['think'], profileId: 'small' },
        cases: cheap.cases.map((one) => ({
          ...one,
          work: { answers: 1, costUsd: 0.1, unknownCosts: 0, durationMs: 1_000 },
        })),
      },
      {
        ...open,
        cases: open.cases.map((one) => ({
          ...one,
          verdict: 'different',
          now: { text: 'Bo', actions: [] },
          changes: [{ what: 'text', then: 'Ada', now: 'Bo' }] as never,
        })),
      },
    ]);
    const compare = (definition: Workflow): void => {
      render(
        <CompareAis
          workflow={definition}
          examples={['x', 'y', 'z']}
          onUse={vi.fn()}
          onClose={vi.fn()}
        />,
      );
    };
    compare(workflow);
    expect(
      await screen.findByRole('region', { name: 'Decide about an answer' }),
    ).toBeInTheDocument();
    cleanup();
    compare(checked);
    expect(await screen.findByText('Small AI would do')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Decide about an answer' })).toBeNull();
    expect(screen.queryByRole('rowheader', { name: /^A step without AI/ })).toBeNull();
  });
});

it('gives each answer the values of its own round', () => {
  const run = {
    id: 'r',
    workflowId: 'w',
    inputs: { tone: 'kind' },
  } as unknown as StoredRun;
  const row = (id: number, nodeId: string, stdout: string): StoredNodeResult =>
    ({
      id,
      nodeId,
      stdout,
      status: 'succeeded',
      startedAt: '2026-12-24T10:00:00Z',
      finishedAt: '2026-12-24T10:00:02Z',
    }) as StoredNodeResult;
  const found = answersIn(
    run,
    [
      row(4, 'think', 'two'),
      row(1, 'read', '{"name":"Ada"}'),
      row(2, 'think', 'one'),
      row(3, 'read', '{"name":"Bo"}'),
    ],
    'think',
    '{{input.tone}} {{node.read.output.name}} {{node.read.output}}',
  );
  expect(found.map(({ answer, vars, durationMs }) => [answer, vars, durationMs])).toEqual(
    [
      [
        'one',
        {
          'input.tone': 'kind',
          'node.read.output': '{"name":"Ada"}',
          'node.read.output.name': 'Ada',
        },
        2_000,
      ],
      [
        'two',
        {
          'input.tone': 'kind',
          'node.read.output': '{"name":"Bo"}',
          'node.read.output.name': 'Bo',
        },
        2_000,
      ],
    ],
  );
});
