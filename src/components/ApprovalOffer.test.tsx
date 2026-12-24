import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { __setMockBackendForTests } from '../lib/backend';
import { createEmptyWorkflow, type Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { ApprovalOffer, StandingNote } from './ApprovalOffer';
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
  expect(await screen.findByText(/The workflow changed since/)).toBeVisible();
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
