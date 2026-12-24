import { expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createEmptyWorkflow, type StoredNodeResult } from '../lib/workflow';
import { RehearsalSummary } from './Rehearsal';

const row = (id: number, nodeId: string, about: unknown): StoredNodeResult => ({
  id,
  runId: 'r',
  nodeId,
  status: 'succeeded',
  stdout: '',
  stderr: '',
  startedAt: '2026-12-24T00:00:00Z',
  structuredJson: JSON.stringify(about),
});

const results = [
  row(1, 'tell', {
    rehearsed: {
      reason: 'sends',
      what: 'Send “News” to your Inbox',
      text: 'Hello',
      unknown: false,
    },
  }),
  row(2, 'each', {
    nested: {
      workflowId: 'w',
      workflowName: 'Post it',
      results: [
        { status: 'succeeded', runId: 'a', heldBack: 1 },
        { status: 'succeeded', runId: 'b', heldBack: 2 },
      ],
    },
  }),
];

it('lists what was held back, also in the workflows it ran, and runs it for real', async () => {
  const onStart = vi.fn();
  render(
    <RehearsalSummary
      workflow={createEmptyWorkflow('W')}
      results={results}
      finished
      starting={false}
      onStart={onStart}
    />,
  );
  expect(screen.getByText(/Send “News” to your Inbox/)).toBeVisible();
  expect(screen.getByText(/3 steps of “Post it” only shown/)).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Run it for real' }));
  expect(onStart).toHaveBeenCalledWith(true);
});

it('rehearses again after the workflow changed, instead of running it for real', async () => {
  const onStart = vi.fn();
  render(
    <RehearsalSummary
      workflow={createEmptyWorkflow('W')}
      results={results}
      finished
      starting={false}
      changed
      onStart={onStart}
    />,
  );
  expect(screen.queryByRole('button', { name: 'Run it for real' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Rehearse it again' }));
  expect(onStart).toHaveBeenCalledWith(false);
});
