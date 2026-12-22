import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { __setMockBackendForTests } from '../lib/backend';
import { describeBackup } from '../lib/backup';
import { BackupSection } from './BackupSection';
import { ConfirmHost } from './ConfirmDialog';
import * as store from '../store';

const backup = {
  createdAt: '2026-12-22T10:00:00Z',
  version: '1.1.0',
  workflows: 12,
  runs: 1340,
  automations: 1,
};

function open(): ReturnType<typeof userEvent.setup> {
  render(
    <>
      <ConfirmHost />
      <BackupSection />
    </>,
  );
  return userEvent.setup();
}

it('says where the backup went, and nothing after a cancelled dialog', async () => {
  const backend = __setMockBackendForTests();
  const save = vi.spyOn(backend, 'saveBackup').mockResolvedValue(null);
  const user = open();
  const button = screen.getByRole('button', { name: 'Save a backup' });
  await user.click(button);
  expect(button).toBeEnabled();
  expect(screen.queryByRole('status')).toBeNull();
  save.mockResolvedValue('/media/disk/Orchevia backup.db');
  await user.click(button);
  expect(
    await screen.findByText('Saved to /media/disk/Orchevia backup.db'),
  ).toBeVisible();
  save.mockRejectedValue('Could not save the backup: disk full');
  await user.click(button);
  expect(await screen.findByRole('alert')).toHaveTextContent('disk full');
});

it('restores only after showing what the file holds', async () => {
  const backend = __setMockBackendForTests();
  const choose = vi.spyOn(backend, 'chooseBackup').mockResolvedValue(backup);
  const restore = vi.spyOn(backend, 'restoreBackup').mockResolvedValue();
  const discard = vi.spyOn(backend, 'discardBackup');
  const user = open();
  await user.click(screen.getByRole('button', { name: 'Restore a backup' }));
  expect(choose).toHaveBeenLastCalledWith(false);
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog).toHaveTextContent('by Orchevia 1.1.0: 12 workflows, 1,340 runs');
  expect(dialog).toHaveTextContent('Schedules and watchers start switched off');
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(restore).not.toHaveBeenCalled();
  expect(discard).toHaveBeenCalledOnce();

  await user.click(screen.getByRole('button', { name: 'Restore an automatic copy' }));
  expect(choose).toHaveBeenLastCalledWith(true);
  await user.click(await screen.findByRole('button', { name: 'Restore and restart' }));
  expect(restore).toHaveBeenCalledOnce();
});

it('explains why a restore is not possible now', async () => {
  const backend = __setMockBackendForTests();
  vi.spyOn(backend, 'chooseBackup').mockRejectedValue(
    'Finish or cancel the 1 running workflow first: restarting would stop it.',
  );
  const user = open();
  await user.click(screen.getByRole('button', { name: 'Restore a backup' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Finish or cancel');
});

it('describes a plain database file without inventing a date', () => {
  expect(describeBackup({ workflows: 1, runs: 0, automations: 2 })).toBe(
    'This file has 1 workflow, 0 runs and 2 schedules and watchers.',
  );
});

it('never restores over edits that are not saved, and says what a backup lacks', async () => {
  const backend = __setMockBackendForTests();
  vi.spyOn(store, 'saveOpenEdits').mockResolvedValue(['Daily digest']);
  const choose = vi.spyOn(backend, 'chooseBackup');
  vi.spyOn(backend, 'saveBackup').mockResolvedValue('/media/disk/a.db');
  const user = open();
  await user.click(screen.getByRole('button', { name: 'Restore a backup' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Open Daily digest');
  expect(choose).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Save a backup' }));
  expect(
    await screen.findByText(/without the unsaved edits in Daily digest/),
  ).toBeVisible();
});
