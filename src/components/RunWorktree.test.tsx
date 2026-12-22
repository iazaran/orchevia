import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { __setMockBackendForTests } from '../lib/backend';
import type { StoredRun } from '../lib/workflow';
import { ConfirmHost } from './ConfirmDialog';
import { RunWorktree } from './RunWorktree';

afterEach(() => vi.restoreAllMocks());

const run: StoredRun = {
  id: 'r1',
  workflowId: 'w',
  status: 'succeeded',
  startedAt: '2026-12-22T10:00:00Z',
  execution: {
    options: {},
    worktree: {
      repo: '/code/app',
      path: '/work/wt',
      owner: 'r1',
      created: true,
      kept: 'It has files that are not committed.',
    },
  },
};

it('shows nothing for a run in the project folder', () => {
  const { container } = render(
    <RunWorktree
      run={{ ...run, execution: { options: {} } }}
      onMessage={vi.fn()}
      onChanged={vi.fn()}
    />,
  );
  expect(container).toBeEmptyDOMElement();
});

it('offers no removal while the run still works', () => {
  render(
    <RunWorktree
      run={{ ...run, status: 'paused' }}
      onMessage={vi.fn()}
      onChanged={vi.fn()}
    />,
  );
  expect(screen.getByText('/work/wt')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Open folder' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Remove worktree/ })).toBeNull();
});

it('asks again before ignored files are deleted', async () => {
  const backend = __setMockBackendForTests();
  const remove = vi
    .spyOn(backend, 'removeRunWorktree')
    .mockResolvedValueOnce({ removed: false, reason: 'Ignored.', ignored: ['.env'] })
    .mockResolvedValueOnce({ removed: true });
  const onMessage = vi.fn();
  const onChanged = vi.fn();
  render(
    <>
      <RunWorktree run={run} onMessage={onMessage} onChanged={onChanged} />
      <ConfirmHost />
    </>,
  );
  expect(screen.getByText(/not committed/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Remove worktree/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
  expect(await screen.findByText(/only in this folder: \.env\./)).toBeInTheDocument();
  expect(remove).toHaveBeenCalledExactlyOnceWith('r1', false);
  fireEvent.click(screen.getByRole('button', { name: 'Delete them' }));
  await waitFor(() => {
    expect(onMessage).toHaveBeenCalledWith('Worktree removed.');
  });
  expect(remove).toHaveBeenLastCalledWith('r1', true);
  expect(onChanged).toHaveBeenCalledOnce();
});

it('says why a worktree stays', async () => {
  const backend = __setMockBackendForTests();
  vi.spyOn(backend, 'removeRunWorktree').mockResolvedValue({
    removed: false,
    reason: 'It has commits that no branch has.',
  });
  const onMessage = vi.fn();
  render(
    <>
      <RunWorktree run={run} onMessage={onMessage} onChanged={vi.fn()} />
      <ConfirmHost />
    </>,
  );
  fireEvent.click(screen.getByRole('button', { name: /Remove worktree/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
  await waitFor(() => {
    expect(onMessage).toHaveBeenCalledWith(
      'The worktree was kept. It has commits that no branch has.',
      'error',
    );
  });
});

it('leaves the folder of the run above to that run', () => {
  const nested = { parentRunId: 'top', nodeId: 'each', resultId: 1, index: 0, total: 1 };
  const worktree = { repo: '/code/app', path: '/work/wt', owner: 'top', created: true };
  const child = (extra: object): StoredRun => ({
    ...run,
    status: 'failed',
    execution: { options: {}, nested, worktree: { ...worktree, ...extra } },
  });
  const view = (extra: object): React.JSX.Element => (
    <RunWorktree run={child(extra)} onMessage={vi.fn()} onChanged={vi.fn()} />
  );
  const { rerender } = render(view({ shared: true }));
  expect(screen.getByText(/worktree of the run that started it/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Open folder' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Remove worktree/ })).toBeNull();
  rerender(view({}));
  expect(screen.getByText(/Recover the first run/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Remove worktree/ })).toBeInTheDocument();
});
