import { expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { __setMockBackendForTests } from '../lib/backend';
import type { OutsideAction } from '../lib/actions';
import { SentView } from './SentView';

it('never shows what everything sent as what needs a look', async () => {
  const backend = __setMockBackendForTests();
  const sent: OutsideAction = {
    id: 1,
    runId: 'run',
    workflowId: 'wf',
    workflowName: 'Offers',
    nodeId: 'send',
    step: 'Send the offer',
    visit: 1,
    part: '',
    kind: 'message',
    target: 'anna@example.com',
    account: '',
    title: 'Your offer',
    content: '',
    revision: '',
    state: 'confirmed',
    proof: 'answer',
    externalId: '',
    url: '',
    problem: '',
    approvalId: null,
    createdAt: '2026-12-28T10:00:00Z',
    updatedAt: '2026-12-28T10:00:00Z',
  };
  const list = vi.spyOn(backend, 'listOutsideActions').mockResolvedValue([sent]);
  render(<SentView />);
  expect(await screen.findByText(/Your offer/)).toBeInTheDocument();
  list.mockRejectedValue(new Error('The computer is away.'));
  await userEvent.setup().click(screen.getByRole('radio', { name: 'Please look' }));
  expect(await screen.findByText('The computer is away.')).toBeVisible();
  expect(screen.queryByText(/Your offer/)).toBeNull();
});
