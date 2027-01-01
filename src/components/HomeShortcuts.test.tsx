import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { __setMockBackendForTests, getBackend } from '../lib/backend';
import { SHORTCUTS_SETTING } from '../lib/home-shortcuts';
import {
  EMPTY_PROFILE,
  PERSONAL_SETTING,
  serializePersonalProfile,
} from '../lib/personal';
import { setUiMode } from '../lib/ui-mode';
import { createEmptyWorkflow, type StoredWorkflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { HomeView } from './HomeView';

const stored = (name: string): StoredWorkflow => {
  const definition = createEmptyWorkflow(name);
  const at = new Date().toISOString();
  return { id: definition.id, name, definition, createdAt: at, updatedAt: at };
};
const [letters, invoices] = [stored('Letters'), stored('Invoices')];

beforeEach(() => {
  localStorage.clear();
  __setMockBackendForTests();
  setUiMode('advanced');
  useAppStore.setState({
    view: 'home',
    homeTask: '',
    workflows: [letters, invoices],
    runs: [],
    activeRuns: [],
    runsCurrent: true,
    automationsCurrent: true,
    schedules: [],
    watchers: [],
    notifications: [],
    pendingIntent: null,
    uiNotices: [],
  });
});

it('keeps a workflow at the top, runs it from there and takes it away again', async () => {
  const user = userEvent.setup();
  useAppStore.setState({
    workflows: [letters, { ...invoices, updatedAt: '2999-01-01T00:00:00Z' }],
  });
  render(<HomeView />);
  const top = screen.getByRole('region', { name: 'Your workflows' });
  const first = (): HTMLElement => within(top).getAllByRole('listitem')[0]!;
  // What changed last comes first, until the person keeps something there.
  expect(first()).toHaveTextContent('Invoices');
  await user.click(screen.getByRole('button', { name: 'Keep Letters at the top' }));
  await waitFor(() => expect(first()).toHaveTextContent('Letters'));
  expect(await getBackend().getSetting(SHORTCUTS_SETTING)).toBe(
    JSON.stringify([letters.id]),
  );
  await user.click(within(top).getByRole('button', { name: 'Run Letters' }));
  expect(useAppStore.getState()).toMatchObject({
    view: 'workflows',
    activeWorkflowId: letters.id,
    pendingIntent: { kind: 'run' },
  });
  await user.click(within(top).getByRole('button', { name: 'Keep Letters at the top' }));
  await waitFor(() => expect(first()).toHaveTextContent('Invoices'));
});

it('says why a workflow that changed long ago is among the first', async () => {
  const at = new Date(Date.now() - 86_400_000).toISOString();
  const many = Array.from({ length: 8 }, (_, number) => ({
    ...stored(`New ${String(number)}`),
    updatedAt: '2999-01-01T00:00:00Z',
  }));
  useAppStore.setState({ workflows: [letters, ...many] });
  const stamp = { workflowId: letters.id, status: 'succeeded' as const, startedAt: at };
  vi.spyOn(getBackend(), 'runStamps').mockResolvedValue([stamp, stamp, stamp]);
  render(<HomeView />);
  const top = screen.getByRole('region', { name: 'Your workflows' });
  expect(await within(top).findByText('You ran it 3 times in two weeks')).toBeVisible();
  expect(within(top).getAllByRole('listitem')[0]).toHaveTextContent('Letters');
});

it('keeps both of two quick choices', async () => {
  render(<HomeView />);
  screen.getByRole('button', { name: 'Keep Letters at the top' }).click();
  screen.getByRole('button', { name: 'Keep Invoices at the top' }).click();
  await waitFor(async () =>
    expect(await getBackend().getSetting(SHORTCUTS_SETTING)).toBe(
      JSON.stringify([letters.id, invoices.id]),
    ),
  );
  await waitFor(() =>
    expect(screen.getAllByRole('button', { pressed: true })).toHaveLength(2),
  );
});

it('offers tasks from the work of this person', async () => {
  await getBackend().setSetting(
    PERSONAL_SETTING,
    serializePersonalProfile({ ...EMPTY_PROFILE, roles: ['support'] }),
  );
  render(<HomeView />);
  const task = await screen.findByRole('button', { name: 'Answer a complaint' });
  await userEvent.setup().click(task);
  expect(useAppStore.getState().homeTask).toContain('calm and friendly answer');
});

it('shows only what has something to say in the simple view', () => {
  useAppStore.setState({
    runs: [
      {
        id: 'done',
        workflowId: letters.id,
        status: 'succeeded',
        startedAt: new Date().toISOString(),
      },
    ],
  });
  const { unmount } = render(<HomeView />);
  for (const name of ['Running now', 'Up next', 'Recent runs', 'Needs you'])
    expect(screen.getByRole('region', { name })).toBeInTheDocument();
  unmount();
  setUiMode('simple');
  const at = new Date().toISOString();
  useAppStore.setState({
    runs: [{ id: 'r', workflowId: letters.id, status: 'paused', startedAt: at }],
  });
  render(<HomeView />);
  expect(screen.getByRole('region', { name: 'Recent runs' })).toBeInTheDocument();
  for (const name of ['Usage this month', 'At a glance', 'Activity · last 14 days'])
    expect(screen.getByRole('region', { name })).toBeVisible();
  for (const name of ['Running now', 'Up next'])
    expect(screen.queryByRole('region', { name })).toBeNull();
});
