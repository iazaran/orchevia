import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { __setMockBackendForTests } from '../lib/backend';
import type { StartProblem, StartProblemKind } from '../lib/start-problem';
import { expectNoAxeViolations } from '../test/axe';
import { StartProblemScreen } from './StartProblemScreen';

const copy = {
  name: 'before-update-20261222-100000-abc123.db',
  madeAt: '2026-12-22T10:00:00Z',
  beforeRestore: false,
};
const backup = {
  createdAt: '2026-12-22T10:00:00Z',
  version: '1.1.1',
  workflows: 12,
  runs: 3,
  automations: 1,
};

function problem(kind: StartProblemKind, copies = [copy]): StartProblem {
  return {
    kind,
    copies,
    detail: 'sqlite error: file is not a database',
    version: '1.2.0',
    database: '/home/person/.local/share/dev.orchevia.app/orchevia.db',
  };
}

async function open(found: StartProblem | null): Promise<{
  backend: ReturnType<typeof __setMockBackendForTests>;
  user: ReturnType<typeof userEvent.setup>;
}> {
  const backend = __setMockBackendForTests();
  vi.spyOn(backend, 'startProblem').mockResolvedValue(found);
  render(
    <StartProblemScreen>
      <p>The app</p>
    </StartProblemScreen>,
  );
  if (found !== null) await screen.findByRole('heading', { level: 1 });
  return { backend, user: userEvent.setup() };
}

it('shows the app when there is no problem', async () => {
  await open(null);
  expect(await screen.findByText('The app')).toBeVisible();
});

it('goes back to a copy only after showing what is in it', async () => {
  const { backend, user } = await open(problem('damaged'));
  const choose = vi.spyOn(backend, 'chooseAutomaticCopy').mockResolvedValue(backup);
  const restore = vi.spyOn(backend, 'restoreBackup').mockResolvedValue();
  const discard = vi.spyOn(backend, 'discardBackup');
  await expectNoAxeViolations(document.body);
  const button = screen.getByRole('button', { name: /before an update$/ });
  await user.click(button);
  expect(choose).toHaveBeenCalledWith(copy.name);
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog).toHaveTextContent('by Orchevia 1.1.1: 12 workflows, 3 runs');
  expect(dialog).toHaveTextContent('Schedules and watchers start switched off');
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(restore).not.toHaveBeenCalled();
  expect(discard).toHaveBeenCalledOnce();
  await waitFor(() => {
    expect(button).toHaveFocus();
  });
  await user.click(button);
  await user.click(await screen.findByRole('button', { name: 'Go back and restart' }));
  await waitFor(() => {
    expect(restore).toHaveBeenCalledOnce();
  });
});

it('says why a copy cannot be used and lets the person choose another file', async () => {
  const { backend, user } = await open(problem('damaged', []));
  expect(screen.getByText(/has made no copy on this computer yet/)).toBeVisible();
  const choose = vi
    .spyOn(backend, 'chooseBackup')
    .mockRejectedValue('This file is not an Orchevia backup.');
  await user.click(
    screen.getByRole('button', { name: 'Choose a backup that you saved' }),
  );
  expect(choose).toHaveBeenCalledWith(false);
  expect(await screen.findByRole('alert')).toHaveTextContent('not an Orchevia backup');
});

it('starts empty only after a second question', async () => {
  const { backend, user } = await open(problem('damaged'));
  const empty = vi.spyOn(backend, 'startEmpty').mockResolvedValue();
  await user.click(screen.getByRole('button', { name: 'Start without your workflows' }));
  const dialog = await screen.findByRole('alertdialog');
  expect(dialog).toHaveTextContent('moves the damaged file to its folder “backups”');
  expect(empty).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole('button', { name: 'Start empty' }));
  await waitFor(() => {
    expect(empty).toHaveBeenCalledOnce();
  });
});

it.each<[StartProblemKind, RegExp]>([
  ['noSpace', /disk is full/],
  ['noAccess', /may not read or change the folder/],
  ['inUse', /Another program is using the file/],
])('offers no older copy when the file itself is fine: %s', async (kind, text) => {
  const { backend, user } = await open(problem(kind));
  expect(screen.getByText(text)).toBeVisible();
  expect(screen.queryByRole('heading', { name: 'Go back to a copy' })).toBeNull();
  expect(screen.queryByRole('button', { name: /Start without/ })).toBeNull();
  const again = vi.spyOn(backend, 'startAgain').mockResolvedValue();
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(again).toHaveBeenCalledOnce();
});

it('opens the help page and gives the details for a report', async () => {
  const { backend, user } = await open(problem('other'));
  expect(screen.getByText('sqlite error: file is not a database')).toBeVisible();
  expect(screen.queryByRole('button', { name: /Start without/ })).toBeNull();
  const link = vi.spyOn(backend, 'openExternalUrl').mockResolvedValue();
  await user.click(screen.getByRole('button', { name: 'Read the help page' }));
  expect(link).toHaveBeenCalledWith(
    'https://github.com/iazaran/orchevia/blob/main/docs/install-and-recover.md',
  );
});
