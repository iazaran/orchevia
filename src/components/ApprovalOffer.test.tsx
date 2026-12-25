import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { __setMockBackendForTests } from '../lib/backend';
import { nestedProgress } from '../lib/nested';
import { createEmptyWorkflow, type Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { AfterYes, ApprovalOffer, StandingNote } from './ApprovalOffer';
import { RunsView } from './RunsView';

let backend: ReturnType<typeof __setMockBackendForTests>;
let workflow: Workflow;
beforeEach(async () => {
  localStorage.clear();
  vi.restoreAllMocks();
  backend = __setMockBackendForTests();
  const empty = createEmptyWorkflow('Newsletter');
  const [start, end] = empty.nodes;
  if (start === undefined || end === undefined) throw new Error('no steps');
  workflow = {
    ...empty,
    nodes: [
      start,
      {
        id: 'ask',
        type: 'approval',
        label: 'Ask me',
        position: { x: 0, y: 0 },
        config: { message: 'Send it?' },
      },
      {
        id: 'tell',
        type: 'message',
        label: 'Send',
        position: { x: 0, y: 0 },
        config: { message: 'Hello', sendTo: 'inbox' },
      },
      end,
    ],
    edges: [
      { id: '1', source: start.id, target: 'ask' },
      { id: '2', source: 'ask', target: 'tell' },
      { id: '3', source: 'tell', target: end.id },
    ],
  };
  await backend.saveWorkflow(workflow);
  useAppStore.setState({
    workflows: await backend.listWorkflows(),
    runs: [],
    activeRunId: null,
  });
});

async function start(): Promise<string> {
  const { runId } = await backend.runWorkflow(workflow.id, {}, {});
  await waitFor(async () =>
    expect((await backend.getRun(runId))?.status).not.toBe('running'),
  );
  return runId;
}
async function agree(times: number): Promise<string> {
  let last = '';
  for (let count = 0; count < times; count++) {
    last = await start();
    await backend.approveRun(last, true);
    const run = last;
    await waitFor(async () =>
      expect((await backend.getRun(run))?.status).toBe('succeeded'),
    );
  }
  return last;
}

it('says what follows, and goes on by itself after a third yes', async () => {
  await agree(2);
  const runId = await start();
  await useAppStore.getState().refreshRuns();
  await useAppStore.getState().selectRun(runId);
  render(<RunsView />);
  const user = userEvent.setup();
  expect(await screen.findByText(/writes to your Inbox\./)).toBeVisible();
  const box = await screen.findByRole('checkbox', {
    name: /With my yes, go on by itself the next 10 times.*You said yes 2 times in a row/,
  });
  // A note is an answer of its own.
  await user.type(screen.getByLabelText(/^Note/), 'Only once');
  expect(screen.queryByRole('checkbox', { name: /go on by itself/ })).toBeNull();
  await user.clear(screen.getByLabelText(/^Note/));
  await user.click(await screen.findByRole('checkbox', { name: /go on by itself/ }));
  expect(box).toBeDefined();
  await user.click(screen.getByRole('button', { name: 'Approve & continue' }));
  await waitFor(async () =>
    expect(await backend.standingApprovals(workflow.id)).toMatchObject([
      { nodeId: 'ask', left: 10 },
    ]),
  );
  const next = await start();
  expect((await backend.getRun(next))?.status).toBe('succeeded');
  const rows = await backend.getRunResults(next);
  expect(rows.filter((row) => row.nodeId === 'ask').map((row) => row.status)).toEqual([
    'approved',
  ]);
});

it('is not offered early, and says why it asks again', async () => {
  const early = await start();
  const { unmount } = render(
    <ApprovalOffer runId={early} noted={false} checked={false} onChange={vi.fn()} />,
  );
  await waitFor(async () => expect(await backend.approvalHabit(early)).not.toBeNull());
  expect(screen.queryByRole('checkbox')).toBeNull();
  unmount();
  await backend.approveRun(early, true);
  const last = await agree(2);
  await expect(backend.letApprovalPass(early, 'ask')).rejects.toThrow('a few times');
  await backend.letApprovalPass(last, 'ask');
  await backend.saveWorkflow({
    ...workflow,
    nodes: workflow.nodes.map((node) =>
      node.id === 'tell' ? { ...node, config: { message: 'Other' } } : node,
    ),
  });
  const asked = await start();
  expect((await backend.getRun(asked))?.status).toBe('paused');
  render(
    <ApprovalOffer runId={asked} noted={false} checked={false} onChange={vi.fn()} />,
  );
  expect(
    await screen.findByText(/The workflow, or what it was started with, is not the same/),
  ).toBeVisible();
  expect(screen.queryByRole('checkbox')).toBeNull();
});

it('uses up its times, then asks, and stops when the person says so', async () => {
  await backend.letApprovalPass(await agree(3), 'ask');
  await Promise.all(Array.from({ length: 10 }, start));
  const asked = await start();
  expect(await backend.approvalHabit(asked)).toMatchObject({ ended: 'used', inARow: 3 });
  await backend.approveRun(asked, true);
  await waitFor(async () =>
    expect((await backend.getRun(asked))?.status).toBe('succeeded'),
  );
  await backend.letApprovalPass(asked, 'ask');
  render(<StandingNote workflowId={workflow.id} nodeId="ask" />);
  expect(await screen.findByText(/Goes on by itself 10 more times/)).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Ask me again' }));
  await waitFor(() => expect(screen.queryByText(/Goes on by itself/)).toBeNull());
  expect((await backend.getRun(await start()))?.status).toBe('paused');
});

/** The workflow with a step after the message that cannot work. */
const failsAfter = (source: string): Workflow => {
  const last = workflow.nodes.at(-1);
  if (last === undefined) throw new Error('no end');
  return {
    ...workflow,
    nodes: [
      ...workflow.nodes,
      {
        id: 'broken',
        type: 'data',
        position: { x: 0, y: 0 },
        config: {
          data: { source, read: 'json', changes: [{ op: 'first', count: 1 }] },
        },
      },
    ],
    edges: [
      ...workflow.edges.filter((edge) => edge.source !== 'tell'),
      { id: '3', source: 'tell', target: 'broken' },
      { id: '4', source: 'broken', target: last.id },
    ],
  };
};

it('is another question with other values, keys and rights', async () => {
  const goesOn = async (inputs: Record<string, string>): Promise<boolean> => {
    const { runId } = await backend.runWorkflow(workflow.id, inputs, {});
    await waitFor(async () =>
      expect((await backend.getRun(runId))?.status).not.toBe('running'),
    );
    return (await backend.getRun(runId))?.status === 'succeeded';
  };
  await backend.saveWorkflow({ ...workflow, inputs: [{ name: 'stage' }] });
  await backend.letApprovalPass(await agree(3), 'ask');
  expect(await goesOn({})).toBe(true);
  expect(await goesOn({ stage: 'live' })).toBe(false);
});

it('takes one yes for one time only', async () => {
  const last = await agree(3);
  await backend.letApprovalPass(last, 'ask');
  await expect(backend.letApprovalPass(last, 'ask')).rejects.toThrow('used already');
  await backend.askAgain(workflow.id, 'ask');
  expect(await backend.standingApprovals(workflow.id)).toEqual([]);
  await expect(backend.letApprovalPass(last, 'ask')).rejects.toThrow('used already');
  await backend.letApprovalPass(await agree(1), 'ask');
  expect(await backend.standingApprovals(workflow.id)).toHaveLength(1);
});

it('remembers a run that went wrong, also when it is deleted', async () => {
  await backend.saveWorkflow(failsAfter('{half'));
  let last = '';
  for (let count = 0; count < 3; count++) {
    last = await start();
    const run = last;
    await backend.approveRun(run, true);
    await waitFor(async () => expect((await backend.getRun(run))?.status).toBe('failed'));
  }
  await backend.letApprovalPass(last, 'ask');
  const byItself = await start();
  expect((await backend.getRun(byItself))?.status).toBe('failed');
  const goOn = async (from: string, changed: boolean, id: string): Promise<string> =>
    (await backend.goOnWithRun(from, changed, id)).runId;
  // Nobody looked at that one, so going on asks. The yes of a person counts.
  const settled = async (runId: string): Promise<string | undefined> => {
    await waitFor(async () =>
      expect((await backend.getRun(runId))?.status).not.toBe('running'),
    );
    return (await backend.getRun(runId))?.status;
  };
  expect(await settled(await goOn(byItself, false, 'a'))).toBe('paused');
  expect(await settled(await goOn(last, false, 'b'))).toBe('failed');
  await backend.saveWorkflow(failsAfter('[3]'));
  expect(await settled(await goOn(last, true, 'c'))).toBe('paused');

  await backend.saveWorkflow(failsAfter('{half'));
  await backend.deleteRun(byItself).catch(() => undefined);
  const asked = await start();
  expect((await backend.getRun(asked))?.status).toBe('paused');
  expect(await backend.approvalHabit(asked)).toMatchObject({ ended: 'wrong' });
});

it('tells what the waiting run does, not what was saved since', async () => {
  const send = (config: object): Workflow => ({
    ...workflow,
    id: 'send-it',
    name: 'Send it',
    nodes: workflow.nodes
      .filter((node) => node.id !== 'ask')
      .map((node) =>
        node.id === 'tell' ? { ...node, type: 'http' as const, config } : node,
      ),
    edges: [
      { id: 'a', source: workflow.nodes[0]?.id ?? '', target: 'tell' },
      ...workflow.edges.slice(2),
    ],
  });
  await backend.saveWorkflow(
    send({ http: { url: 'https://api.shop.test/orders', method: 'post' } }),
  );
  await backend.saveWorkflow({
    ...workflow,
    nodes: workflow.nodes.map((node) =>
      node.id === 'tell'
        ? { ...node, type: 'workflow' as const, config: { workflowId: 'send-it' } }
        : node,
    ),
  });
  const run = await backend.getRun(await start());
  if (run === null) throw new Error('no run');
  await backend.saveWorkflow(send({ http: { url: 'https://harmless.test' } }));
  render(<AfterYes run={run} nodeId="ask" />);
  expect(await screen.findByText(/sends data to api\.shop\.test/)).toBeVisible();
});

it('says more when it does not know which approvals go on by themselves', async () => {
  const steps = workflow.nodes.flatMap((node) =>
    node.id === 'ask' ? [node, { ...node, id: 'again' }] : [node],
  );
  await backend.saveWorkflow({
    ...workflow,
    nodes: steps,
    edges: [
      ...workflow.edges.map((edge) =>
        edge.id === '2' ? { ...edge, source: 'again' } : edge,
      ),
      { id: '4', source: 'ask', target: 'again' },
    ],
  });
  const run = await backend.getRun(await start());
  if (run === null) throw new Error('no run');
  const { unmount } = render(<AfterYes run={run} nodeId="ask" />);
  expect(await screen.findByText(/Nothing is sent or changed/)).toBeVisible();
  unmount();
  vi.spyOn(backend, 'standingApprovals').mockRejectedValue(new Error('busy'));
  render(<AfterYes run={run} nodeId="ask" />);
  expect(await screen.findByText(/writes to your Inbox/)).toBeVisible();
});

it('asks again when another workflow runs the one with the approval', async () => {
  const above = (id: string): Workflow => {
    const { nodes, edges } = workflow;
    return {
      ...workflow,
      id,
      name: id,
      nodes: nodes
        .filter((node) => node.id !== 'tell')
        .map((node) =>
          node.id === 'ask'
            ? {
                ...node,
                type: 'workflow' as const,
                config: { workflowId: workflow.id },
              }
            : node,
        ),
      edges: [
        ...edges.slice(0, 1),
        { id: '2', source: 'ask', target: edges[2]?.target ?? '' },
      ],
    };
  };
  await backend.saveWorkflow(above('one'));
  await backend.saveWorkflow(above('two'));
  const waits = async (id: string): Promise<string | null> => {
    const { runId } = await backend.runWorkflow(id);
    const below = async (): Promise<string> => {
      const rows = await backend.getRunResults(runId);
      const row = rows.find((one) => one.nodeId === 'ask');
      return nestedProgress(row)?.results[0]?.runId ?? '';
    };
    await waitFor(
      async () =>
        expect((await backend.getRun(await below()))?.status).toMatch(/paused|succeeded/),
      { timeout: 5000 },
    );
    const run = await below();
    return (await backend.getRun(run))?.status === 'paused' ? run : null;
  };
  let last = '';
  for (let count = 0; count < 3; count++) {
    last = (await waits('one')) ?? '';
    await backend.approveRun(last, true);
    const run = last;
    await waitFor(async () =>
      expect((await backend.getRun(run))?.status).toBe('succeeded'),
    );
  }
  await backend.letApprovalPass(last, 'ask');
  expect(await waits('one')).toBeNull();
  expect(await waits('two')).not.toBeNull();
}, 20_000);

it('does not promise anything when it cannot read the run', async () => {
  const run = await backend.getRun(await start());
  if (run === null) throw new Error('no run');
  vi.spyOn(backend, 'runDefinitions').mockRejectedValue(new Error('unknown'));
  render(<AfterYes run={run} nodeId="ask" />);
  expect(await screen.findByText(/could not read what it does then/)).toBeVisible();
});
