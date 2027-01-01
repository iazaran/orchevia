import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProfile } from '../lib/agents';
import { __setMockBackendForTests } from '../lib/backend';
import type { Watcher } from '../lib/scheduler';
import { createEmptyWorkflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { AgentsView } from './AgentsView';
import { AutomationsView } from './AutomationsView';
import { ConfirmHost } from './ConfirmDialog';
import { KEPT_NEWER, mayReplace } from './mayReplace';

type Mock = ReturnType<typeof __setMockBackendForTests>;
let backend: Mock;
beforeEach(() => {
  localStorage.clear();
  backend = __setMockBackendForTests();
});

const question = (): Promise<HTMLElement> =>
  screen.findByRole('alertdialog', { name: /Replace the newer version/ });

it('asks before an open form of a watcher replaces a newer version', async () => {
  const user = userEvent.setup();
  const workflow = createEmptyWorkflow('Read');
  const watcher: Watcher = {
    id: 'watch',
    name: 'News',
    workflowId: workflow.id,
    kind: 'newEntry',
    address: 'https://example.org/feed',
    repoDir: '',
    enabled: false,
    checkIntervalSecs: 3600,
  };
  await backend.saveWorkflow(workflow);
  await backend.saveWatcher(watcher);
  await useAppStore.getState().refreshWorkflows();
  await useAppStore.getState().refreshAutomations();
  const other = backend.saveWatcher.bind(backend);
  const save = vi.spyOn(backend, 'saveWatcher');
  render(
    <>
      <AutomationsView />
      <ConfirmHost />
    </>,
  );
  const open = async (): Promise<HTMLElement> => {
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    return screen.findByRole('dialog', { name: 'Automation editor' });
  };
  // Saved by another device: the list on the screen does not know it yet.
  let form = await open();
  await other({ ...watcher, words: 'cats' });
  await user.click(within(form).getByRole('button', { name: /^Save/ }));
  await user.click(within(await question()).getByRole('button', { name: 'Cancel' }));
  expect(await within(form).findByText(KEPT_NEWER)).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  await user.click(within(form).getByRole('button', { name: /^Save/ }));
  await user.click(within(await question()).getByRole('button', { name: 'Replace' }));
  await waitFor(() => {
    expect(save).toHaveBeenCalledOnce();
  });

  // A check that came meanwhile is no newer version.
  await waitFor(() => {
    expect(screen.queryByRole('dialog', { name: 'Automation editor' })).toBeNull();
  });
  form = await open();
  await other({
    ...((await backend.listWatchers())[0] as Watcher),
    lastCheckedAt: '2026-12-28T09:00:00Z',
    lastResult: 'quiet',
  });
  await user.click(within(form).getByRole('button', { name: /^Save/ }));
  await waitFor(() => {
    expect(save).toHaveBeenCalledTimes(2);
  });
});

it('asks before an open form of an AI replaces a newer version', async () => {
  const user = userEvent.setup();
  const profile = { ...createDefaultProfile('claude'), id: 'writer', name: 'Writer' };
  await backend.saveAgentProfile(profile);
  await useAppStore.getState().refreshProfiles();
  const save = vi.spyOn(backend, 'saveAgentProfile');
  render(
    <>
      <AgentsView />
      <ConfirmHost />
    </>,
  );
  await user.click(await screen.findByRole('button', { name: /^Edit/ }));
  const form = await screen.findByRole('dialog', { name: 'Edit AI' });
  // Saved by another device: the list on the screen does not know it yet.
  const newer = (await backend.listAgentProfiles()).map((one) =>
    one.id === 'writer' ? { ...one, model: 'opus' } : one,
  );
  const list = vi.spyOn(backend, 'listAgentProfiles').mockResolvedValue(newer);
  await user.click(within(form).getByRole('button', { name: /^Save/ }));
  await user.click(within(await question()).getByRole('button', { name: 'Cancel' }));
  expect(await screen.findByText(KEPT_NEWER)).toBeVisible();
  list.mockRejectedValueOnce(new Error('The computer does not answer.'));
  await user.click(within(form).getByRole('button', { name: /^Save/ }));
  expect(await screen.findByText('The computer does not answer.')).toBeVisible();
  expect(save).not.toHaveBeenCalled();
});

it('asks before an open form brings back what another device deleted', async () => {
  const user = userEvent.setup();
  const workflow = createEmptyWorkflow('Read');
  const watcher: Watcher = {
    id: 'watch',
    name: 'News',
    workflowId: workflow.id,
    kind: 'newEntry',
    address: 'https://example.org/feed',
    repoDir: '',
    enabled: false,
    checkIntervalSecs: 3600,
  };
  await backend.saveWorkflow(workflow);
  await backend.saveWatcher(watcher);
  await useAppStore.getState().refreshWorkflows();
  await useAppStore.getState().refreshAutomations();
  render(
    <>
      <AutomationsView />
      <ConfirmHost />
    </>,
  );
  await user.click(await screen.findByRole('button', { name: 'Edit' }));
  const form = await screen.findByRole('dialog', { name: 'Automation editor' });
  await backend.deleteWatcher('watch');
  const save = vi.spyOn(backend, 'saveWatcher');
  const answer = async (name: string): Promise<void> => {
    await user.click(within(form).getByRole('button', { name: /^Save/ }));
    const asked = await screen.findByRole('alertdialog', { name: /Bring back 'News'/ });
    await user.click(within(asked).getByRole('button', { name }));
  };
  await answer('Cancel');
  expect(await within(form).findByText(KEPT_NEWER)).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  await answer('Bring back');
  await waitFor(() => {
    expect(save).toHaveBeenCalledOnce();
  });
});

it('sees that somebody else took back the start with the newest one', async () => {
  const watcher = { id: 'w', name: 'News', enabled: true, startWithNewest: true };
  const form = { ...watcher, name: 'All news' };
  render(<ConfirmHost />);
  const save = (now: object): Promise<boolean> =>
    mayReplace(form, watcher, () => Promise.resolve([{ ...watcher, ...now }]));
  // Its first check did that.
  await expect(
    save({ startWithNewest: undefined, lastCheckedAt: '2026-12-28T09:00:00Z' }),
  ).resolves.toBe(true);
  for (const person of [{}, { enabled: false, lastCheckedAt: '2026-12-28T09:00:00Z' }]) {
    const saving = save({ startWithNewest: undefined, ...person });
    const cancel = within(await question()).getByRole('button', { name: 'Cancel' });
    await userEvent.click(cancel);
    await expect(saving).resolves.toBe(false);
  }
});

it('does not overwrite another edit made while deciding', async () => {
  render(<ConfirmHost />);
  let latest = { id: 'one', name: 'Second' };
  const pending = mayReplace(
    { id: 'one', name: 'Mine' },
    { id: 'one', name: 'First' },
    () => Promise.resolve([latest]),
  );
  const dialog = await question();
  latest = { id: 'one', name: 'Third' };
  await userEvent.click(within(dialog).getByRole('button', { name: 'Replace' }));
  expect(await pending).toBe(false);
});
