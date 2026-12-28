import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  __setMockBackendForTests,
  usePairedComputer as pairWith,
  type PairedBrowser,
} from '../lib/backend';
import type { LeftBehind, LookedAt } from '../lib/run-controls';
import { useAppStore } from '../store';
import { ConfirmHost } from './ConfirmDialog';
import { ToolsView } from './EnvironmentView';
import { LeftBehindSection } from './LeftBehind';

let backend: ReturnType<typeof __setMockBackendForTests>;
beforeEach(() => {
  backend = __setMockBackendForTests();
  useAppStore.setState({ uiNotices: [] });
});
afterEach(() => {
  pairWith(null as unknown as PairedBrowser);
  vi.restoreAllMocks();
});

const copy = (name: string, more: Partial<LeftBehind> = {}): LeftBehind => ({
  path: `/work/Worktrees/shop-1a2b3c4d/${name}`,
  repo: '/code/shop',
  runId: name,
  workflow: `Fix ${name}`,
  madeAt: '2026-12-01T10:00:00Z',
  ...more,
});
function leaves(copies: LeftBehind[], looks: Record<string, LookedAt>): void {
  vi.spyOn(backend, 'leftBehind').mockImplementation(() => Promise.resolve(copies));
  vi.spyOn(backend, 'lookAtLeftBehind').mockImplementation((path) =>
    Promise.resolve(looks[path.split('/').pop() ?? ''] ?? { bytes: 0, whole: true }),
  );
}
const show = (): void => {
  render(
    <>
      <LeftBehindSection />
      <ConfirmHost />
    </>,
  );
};
const rows = (): HTMLElement[] =>
  within(screen.getByRole('list', { name: 'What runs left behind' })).getAllByRole(
    'listitem',
  );
const said = (): unknown[] =>
  useAppStore.getState().uiNotices.map(({ content }) => content);

it('says when there is nothing to clean up', async () => {
  show();
  expect(await screen.findByText('There is nothing to clean up.')).toBeInTheDocument();
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

it('says what each copy is, its size, and why it stays', async () => {
  leaves(
    [
      copy('a'),
      copy('b'),
      copy('c', { stays: 'A run still works in it.' }),
      { path: '/work/Worktrees/shop-1a2b3c4d/d', repo: '/code/shop' },
    ],
    {
      a: { bytes: 2_097_152, whole: true },
      b: {
        bytes: 1024,
        whole: false,
        stays: 'It has changes that are not committed: x.',
      },
      c: { bytes: 10, whole: true, stays: 'A run still works in it.' },
    },
  );
  show();
  await screen.findByText(/more than 1\.0 KB|more than 1 KB/);
  await waitFor(() => expect(screen.queryByText('Looking at its files…')).toBeNull());
  const [free, changed, runs, orphan] = rows();
  expect(free).toHaveTextContent('Fix a');
  expect(free).toHaveTextContent(/Copy of shop · .* · 2(\.0)? MB/);
  expect(free).toHaveTextContent('so it can go');
  expect(changed).toHaveTextContent(
    'It stays. It has changes that are not committed: x.',
  );
  expect(runs).toHaveTextContent('It stays. A run still works in it.');
  expect(orphan).toHaveTextContent('A run that is not in the history any more');
  const boxes = rows().map((row) => within(row).getByRole('checkbox'));
  expect(boxes.map((box) => (box as HTMLInputElement).disabled)).toEqual([
    false,
    true,
    true,
    false,
  ]);
  // Every one can be looked at, and a run only while it is there.
  const buttons = (row?: HTMLElement): (string | null)[] =>
    within(row ?? document.body)
      .getAllByRole('button')
      .map((button) => button.textContent);
  expect(buttons(changed)).toEqual(['Open folder', 'Open run']);
  expect(buttons(orphan)).toEqual(['Open folder']);
  expect(screen.getByRole('button', { name: 'Remove…' })).toBeDisabled();
});

it('removes only what was chosen, and only after a yes', async () => {
  const there = [copy('a'), copy('b'), copy('c')];
  leaves(there, {
    a: { bytes: 2_097_152, whole: true },
    b: { bytes: 1_048_576, whole: true },
  });
  const remove = vi.spyOn(backend, 'removeLeftBehind').mockImplementation((path) => {
    if (path.endsWith('/b'))
      return Promise.resolve({
        removed: false,
        reason: 'It has changes that are not committed: y.',
      });
    there.splice(0, 1);
    return Promise.resolve({ removed: true });
  });
  show();
  const box = async (name: string): Promise<HTMLElement> => {
    const found = await screen.findByRole('checkbox', {
      name: new RegExp(`Fix ${name}`),
    });
    await waitFor(() => expect(found).toBeEnabled());
    return found;
  };
  fireEvent.click(await box('a'));
  fireEvent.click(await box('b'));
  expect(screen.getByText(/That makes room: 3(\.0)? MB/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Remove 2 copies…' }));
  const question = await screen.findByRole('alertdialog', { name: 'Remove 2 copies?' });
  expect(question).toHaveTextContent('You cannot bring them back.');
  expect(within(question).getAllByRole('listitem', { hidden: true })).toHaveLength(2);
  fireEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
  await act(async () => {});
  expect(remove).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Remove 2 copies…' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
  // One changed since the list was made. It stays, and the page says why.
  await waitFor(() =>
    expect(said()).toEqual([
      'Copies removed: 1. Copies that stay: 1. It has changes that are not committed: y.',
    ]),
  );
  expect(remove.mock.calls.map(([path]) => path.slice(-1))).toEqual(['a', 'b']);
  await waitFor(() => expect(rows()).toHaveLength(2));
  expect(await box('c')).not.toBeChecked();
});

it('says that nothing was removed when every chosen copy stays', async () => {
  leaves([copy('a')], {});
  vi.spyOn(backend, 'removeLeftBehind').mockResolvedValue({
    removed: false,
    reason: 'It has changes that are not committed: y.',
  });
  show();
  const box = await screen.findByRole('checkbox');
  await waitFor(() => expect(box).toBeEnabled());
  fireEvent.click(box);
  fireEvent.click(screen.getByRole('button', { name: /^Remove/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
  await waitFor(() =>
    expect(said()).toEqual(['Not removed. It has changes that are not committed: y.']),
  );
});

it('takes a copy off the list that went in the meantime', async () => {
  leaves([copy('a'), copy('b')], {});
  vi.spyOn(backend, 'lookAtLeftBehind').mockImplementation((path) =>
    path.endsWith('/a')
      ? Promise.reject(new Error('This folder is not there any more.'))
      : Promise.resolve({ bytes: 1024, whole: true }),
  );
  show();
  await waitFor(() => expect(said()).toEqual(['This folder is not there any more.']));
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(rows()[0]).toHaveTextContent('Fix b');
});

it('is not there in a paired browser', async () => {
  const list = vi.spyOn(backend, 'leftBehind');
  pairWith({ device: 'Office PC', scope: 'a' } as PairedBrowser);
  render(<ToolsView />);
  await act(async () => {});
  expect(screen.getByRole('heading', { name: 'Undo file changes' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'What runs left behind' })).toBeNull();
  expect(list).not.toHaveBeenCalled();
});
