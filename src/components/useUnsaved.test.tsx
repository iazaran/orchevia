import { beforeEach, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { __setMockBackendForTests } from '../lib/backend';
import { createDefaultProfile } from '../lib/agents';
import { createEmptyWorkflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { AgentsView } from './AgentsView';
import { AutomationsView } from './AutomationsView';
import { ConfirmHost } from './ConfirmDialog';
import { AppsView } from './EnvironmentView';
import { MemoryView } from './MemoryView';

const user = userEvent.setup();

beforeEach(async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const workflow = await backend.saveWorkflow(createEmptyWorkflow('Report'));
  useAppStore.setState({
    workflows: [workflow],
    schedules: [
      {
        id: 'monday',
        name: 'Every Monday',
        workflowId: workflow.id,
        kind: { kind: 'daily', hour: 9, minute: 0 },
        missedPolicy: 'skip',
        timezone: 'UTC',
        trusted: false,
        enabled: false,
      },
    ],
    watchers: [],
    notifications: [],
    notificationPrefs: null,
    profiles: [{ ...createDefaultProfile('claude'), name: 'Writer' }],
    tools: [],
    adapters: [],
    generations: [],
    userTemplates: [],
    preferences: [
      {
        key: 'testCommand',
        scope: '*',
        value: 'make test',
        note: '',
        source: 'manual',
        enabled: true,
      },
    ],
    mcpServers: [
      { id: 'docs', name: 'Docs', command: 'uvx', args: ['mine'], enabled: true },
    ],
  });
});

const edit = (): Promise<void> =>
  user.click(screen.getByRole('button', { name: 'Edit' }));

it.each([
  ['a schedule', <AutomationsView key="a" />, edit, 'Name'],
  ['an AI', <AgentsView key="b" />, edit, 'Name'],
  ['an app', <AppsView key="c" />, edit, 'Name'],
  [
    'what it learned',
    <MemoryView key="d" />,
    async () => {
      await user.click(screen.getByText(/^What it learned/));
      await edit();
    },
    'Value',
  ],
])('keeps what somebody changed in the form of %s', async (_what, view, open, label) => {
  render(
    <>
      {view}
      <ConfirmHost />
    </>,
  );
  // Only looking at it asks nothing.
  await open();
  await user.click(screen.getByRole('dialog'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  await edit();
  const dialog = screen.getByRole('dialog');
  await user.type(within(dialog).getByLabelText(label), ' and more');
  await user.click(dialog);
  await user.click(await screen.findByRole('button', { name: 'Stay' }));
  expect(within(dialog).getByLabelText<HTMLInputElement>(label).value).toMatch(
    / and more$/,
  );
  await user.keyboard('{Escape}');
  await user.click(await screen.findByRole('button', { name: 'Leave' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it('asks nothing when only the kind of a new watcher was chosen', async () => {
  render(
    <>
      <AutomationsView />
      <ConfirmHost />
    </>,
  );
  await user.click(screen.getByRole('button', { name: '+ New automation' }));
  await user.click(screen.getByRole('button', { name: /^A page changes/ }));
  await user.click(screen.getByRole('dialog'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  await user.click(screen.getByRole('button', { name: '+ New automation' }));
  await user.click(screen.getByRole('button', { name: /^A page changes/ }));
  await user.type(screen.getByLabelText('Address of the page'), 'example.com');
  await user.click(screen.getByRole('dialog'));
  expect(await screen.findByRole('alertdialog')).toBeVisible();
});

it('asks nothing when only an app of the list was chosen', async () => {
  render(
    <>
      <AppsView />
      <ConfirmHost />
    </>,
  );
  await user.click(screen.getByRole('button', { name: '+ Add an app' }));
  await user.click(screen.getByRole('button', { name: 'Set up Filesystem' }));
  await user.click(screen.getByRole('dialog'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});
