import { beforeEach, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { __setMockBackendForTests, type Backend } from '../lib/backend';
import {
  NO_CHANGES,
  UNDO_SETTING,
  type ChosenFile,
  type FileChange,
} from '../lib/file-changes';
import type { StoredRun } from '../lib/workflow';
import { ConfirmHost } from './ConfirmDialog';
import { UndoFiles, UndoSetting } from './UndoFiles';

const run: StoredRun = {
  id: 'r',
  workflowId: 'w',
  status: 'succeeded',
  startedAt: '2026-12-24T00:00:00Z',
};

const file = (
  relPath: string,
  kind: FileChange['kind'],
  state: FileChange['state'],
): FileChange => ({
  path: `/work/${relPath}`,
  folder: '/work',
  relPath,
  kind,
  state,
  seen: `${relPath} as it is now`,
});
const chosen = (relPath: string): ChosenFile => ({
  path: `/work/${relPath}`,
  seen: `${relPath} as it is now`,
});

let backend: Backend;
beforeEach(() => {
  localStorage.clear();
  backend = __setMockBackendForTests();
});

it('puts the ticked files back, leaves the doubtful ones alone, and takes it back', async () => {
  const files = [
    file('a.txt', 'changed', 'ready'),
    file('b.txt', 'new', 'ready'),
    file('mine.txt', 'changed', 'later'),
    file('film.mp4', 'changed', 'noCopy'),
  ];
  const look = vi
    .spyOn(backend, 'runChanges')
    .mockResolvedValue({ ...NO_CHANGES, files });
  const put = vi.spyOn(backend, 'putFilesBack').mockResolvedValue({
    ...NO_CHANGES,
    files: [file('a.txt', 'changed', 'undone'), ...files.slice(1)],
    problems: [{ relPath: 'b.txt', problem: 'It is in use.' }],
  });
  const onDone = vi.fn();
  const user = userEvent.setup();
  render(<UndoFiles run={run} onDone={onDone} />);
  expect(await screen.findByText(/3 changed, 1 new/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Undo file changes…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Undo file changes' });
  const box = (name: RegExp): HTMLElement =>
    within(dialog).getByRole('checkbox', { name });
  // The list is made when it opens, not when the page did.
  expect(look).toHaveBeenCalledTimes(2);
  expect(box(/a\.txt/)).toBeChecked();
  expect(box(/b\.txt.*will be removed/)).toBeChecked();
  expect(box(/mine\.txt.*Something else changed it too/)).not.toBeChecked();
  expect(box(/film\.mp4.*no copy of it/)).toBeDisabled();
  await user.click(box(/a\.txt/));
  // Only a new file is left.
  expect(within(dialog).getByRole('button', { name: 'Remove 1 file' })).toBeEnabled();
  await user.click(box(/a\.txt/));
  await user.click(within(dialog).getByRole('button', { name: 'Put 2 files back' }));
  expect(put).toHaveBeenCalledWith('r', [chosen('a.txt'), chosen('b.txt')], false);
  expect(await screen.findByText('It is in use.')).toBeVisible();
  expect(screen.getByText('1 file is as before this run.')).toBeVisible();
  expect(onDone).toHaveBeenCalledOnce();
  await user.click(screen.getByRole('button', { name: 'Bring the changes back' }));
  expect(put).toHaveBeenLastCalledWith('r', [chosen('a.txt')], true);
});

it('never offers a file that has the rows of another run too', async () => {
  const other = { runId: 'b', name: 'Invoices', at: '2026-12-24T09:00:00Z' };
  const table = file('table.csv', 'changed', 'later');
  const files = [
    file('a.txt', 'changed', 'ready'),
    { ...table, other: { ...other, isLater: true } },
    {
      ...file('log.csv', 'new', 'later'),
      other: { ...other, name: '', isLater: false },
    },
    { ...file('list.csv', 'changed', 'later'), unread: true },
  ];
  vi.spyOn(backend, 'runChanges').mockResolvedValue({ ...NO_CHANGES, files });
  const put = vi.spyOn(backend, 'putFilesBack').mockResolvedValue(NO_CHANGES);
  const user = userEvent.setup();
  render(<UndoFiles run={run} onDone={vi.fn()} />);
  await user.click(await screen.findByRole('button', { name: 'Undo file changes…' }));
  const box = (name: RegExp): HTMLElement => screen.getByRole('checkbox', { name });
  const later = box(/table\.csv.*“Invoices” changed it too.*Undo that run first/);
  expect(later).toBeDisabled();
  expect(later).not.toBeChecked();
  const beside = box(/log\.csv.*new\. Another run changed it at the same time/);
  expect(beside).toBeDisabled();
  const unread = box(/list\.csv.*What another run changed cannot be read/);
  expect(unread).toBeDisabled();
  expect(unread).not.toBeChecked();
  // Also not with one press for all of them.
  await user.click(screen.getByRole('button', { name: 'Put 1 file back' }));
  expect(put).toHaveBeenCalledWith('r', [chosen('a.txt')], false);
});

it('leaves alone what the person changed after putting it back', async () => {
  const files = [file('a.txt', 'changed', 'own')];
  vi.spyOn(backend, 'runChanges').mockResolvedValue({ ...NO_CHANGES, files });
  const put = vi
    .spyOn(backend, 'putFilesBack')
    .mockResolvedValue({ ...NO_CHANGES, files, saved: ['a (kept).txt'] });
  render(<UndoFiles run={run} onDone={vi.fn()} />);
  expect(
    await screen.findByText(/1 file changed after you put it back, so it stays/),
  ).toBeVisible();
  // Both versions are there then.
  await userEvent.click(
    screen.getByRole('button', { name: 'Save the run’s version beside it' }),
  );
  expect(put).toHaveBeenCalledWith('r', [chosen('a.txt')], true);
  expect(await screen.findByText('a (kept).txt')).toBeVisible();
});

it('shows what is wrong also when no file is left in the list', async () => {
  vi.spyOn(backend, 'runChanges').mockResolvedValue({
    ...NO_CHANGES,
    problems: [{ relPath: 'a.txt', problem: 'Its folder is somewhere else now.' }],
  });
  render(<UndoFiles run={run} onDone={vi.fn()} />);
  expect(await screen.findByText('Its folder is somewhere else now.')).toBeVisible();
});

it('says that the list is not complete, also when it is empty', async () => {
  vi.spyOn(backend, 'runChanges').mockResolvedValue({ ...NO_CHANGES, partial: true });
  render(<UndoFiles run={run} onDone={vi.fn()} />);
  expect(await screen.findByText(/Some files could not be looked at/)).toBeVisible();
  expect(screen.queryByRole('button')).toBeNull();
});

it('says nothing about a run that changed no file', async () => {
  const { container } = render(<UndoFiles run={run} onDone={vi.fn()} />);
  await vi.waitFor(() => expect(container).toBeEmptyDOMElement());
});

it('asks before it deletes the copies', async () => {
  vi.spyOn(backend, 'undoSpace').mockResolvedValue(5 * 1024 * 1024);
  const user = userEvent.setup();
  render(
    <>
      <UndoSetting />
      <ConfirmHost />
    </>,
  );
  const box = await screen.findByRole('checkbox', { name: /5(\.0)? MB now/ });
  expect(box).toBeChecked();
  await user.click(box);
  await user.click(await screen.findByRole('button', { name: 'Delete the copies' }));
  await vi.waitFor(async () => expect(await backend.getSetting(UNDO_SETTING)).toBe('0'));
  expect(box).not.toBeChecked();
});

it('says that the list cannot be read, and reads it again', async () => {
  const changes = vi.spyOn(backend, 'runChanges');
  changes.mockRejectedValueOnce(new Error('The disk is not there.'));
  changes.mockResolvedValue({ ...NO_CHANGES, files: [file('a.txt', 'new', 'ready')] });
  render(<UndoFiles run={run} onDone={vi.fn()} />);
  expect(await screen.findByRole('status')).toHaveTextContent('The disk is not there.');
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText(/1 new/)).toBeVisible();
});
