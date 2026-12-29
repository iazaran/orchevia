import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { __setMockBackendForTests } from '../lib/backend';
import { WorkflowReliability } from './WorkflowReliability';

it('opens the exact failure, disables stale downloads and offers all saved rows without names', async () => {
  const backend = __setMockBackendForTests();
  const save = vi.spyOn(backend, 'saveTextAs').mockResolvedValue(null);
  const user = userEvent.setup();
  const now = Date.now();
  const props: Omit<React.ComponentProps<typeof WorkflowReliability>, 'updating'> = {
    now,
    openRun: vi.fn(),
    refresh: () => Promise.resolve({ now, stamps: props.stamps }),
    workflowName: (id: string) => 'Example ' + id,
    stamps: [
      {
        workflowId: 'secret-id',
        failedRunId: 'failure',
        status: 'failed' as const,
        startedAt: new Date(now).toISOString(),
      },
      {
        workflowId: 'old',
        status: 'succeeded' as const,
        startedAt: new Date(now - 12 * 86400000).toISOString(),
      },
    ],
  };
  const view = render(<WorkflowReliability {...props} updating />);
  await user.click(screen.getByText('Workflow reliability'));
  const download = await screen.findByRole('button', { name: 'Save report as CSV' });
  expect(download).toBeDisabled();
  view.rerender(<WorkflowReliability {...props} updating={false} />);
  await user.click(screen.getByRole('button', { name: 'Open last failure' }));
  expect(props.openRun).toHaveBeenCalledWith('failure');
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  await user.selectOptions(screen.getByRole('combobox'), '30');
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  await user.click(download);
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0]?.[1].split('\n')).toHaveLength(3);
  expect(save.mock.calls[0]?.[1]).not.toMatch(/secret-id|Example/);
  expect(screen.getAllByRole('button', { name: 'Open last failure' })).toHaveLength(1);
  save.mockRejectedValueOnce(new Error('No disk space'));
  await user.click(download);
  expect(await screen.findByText('No disk space')).toBeVisible();
  view.rerender(
    <WorkflowReliability
      {...props}
      updating={false}
      refresh={() => Promise.resolve(null)}
    />,
  );
  await user.click(download);
  expect(await screen.findByText(/Run history changed/)).toBeVisible();
  expect(save).toHaveBeenCalledTimes(2);
  view.rerender(
    <WorkflowReliability
      {...props}
      updating={false}
      stamps={[
        {
          workflowId: 'w',
          startedAt: new Date(now).toISOString(),
          status: 'failed',
          unreadable: true,
        },
      ]}
    />,
  );
  expect(screen.getByText('Unreadable runs left out: 1')).toBeVisible();
  expect(screen.queryByText('No real runs in this period.')).toBeNull();
  expect(screen.queryByText('Save report as CSV')).toBeNull();
});
