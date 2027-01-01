// What the pages of a paired browser do when the computer is slow to answer (v1.2.0).
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FirstResult } from './components/FirstResult';
import { HomeView } from './components/HomeView';
import { InboxView } from './components/InboxView';
import { RunsView } from './components/RunsView';
import {
  __setMockBackendForTests,
  usePairedComputer,
  type PairedBrowser,
} from './lib/backend';
import { builtinTemplates } from './lib/templates';
import {
  createEmptyWorkflow,
  type StoredNodeResult,
  type StoredRun,
} from './lib/workflow';
import type { OutsideAction } from './lib/actions';
import { useAppStore } from './store';

let delay = 0;
const late = (): Promise<never> => Promise.reject(new Error('The computer is slow.'));
const pristine = useAppStore.getState();
let backend: ReturnType<typeof __setMockBackendForTests>;
const run = (id: string, status: StoredRun['status']): StoredRun => ({
  id,
  workflowId: 'wf',
  status,
  startedAt: new Date().toISOString(),
});

beforeEach(() => {
  localStorage.clear();
  delay = 0;
  usePairedComputer({
    level: 'full',
    refreshDelayMs: () => delay,
    invoke: late,
    devices: () => undefined,
    recover: () => Promise.resolve(),
    dismiss: () => Promise.resolve(),
    status: () => '',
    subscribe: () => () => undefined,
    email: '',
    device: 'phone',
    scope: 'test',
  });
  backend = __setMockBackendForTests();
  useAppStore.setState(
    { ...pristine, pairedConnection: { online: true }, runs: [], activeRuns: [] },
    true,
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  usePairedComputer(null as unknown as PairedBrowser);
  useAppStore.setState(pristine, true);
});

it('does not say in the Inbox that all is done when nobody answered', async () => {
  const list = vi.spyOn(backend, 'listNotifications').mockImplementation(late);
  useAppStore.setState({ view: 'inbox', notifications: [] });
  const look = (): Promise<void> => useAppStore.getState().refreshNotifications();
  render(<InboxView />);
  await act(look);
  expect(screen.getByRole('heading', { name: 'Nothing is known yet' })).toBeVisible();
  expect(screen.queryByText(/Nothing new/)).toBeNull();
  const entry = {
    id: 1,
    kind: 'failure',
    title: 'Run failed',
    body: 'Details',
    read: false,
    createdAt: new Date().toISOString(),
  };
  list.mockResolvedValue([entry]);
  await act(look);
  expect(screen.queryByText(/has not answered/)).toBeNull();
  list.mockImplementation(late);
  await act(look);
  expect(screen.getByText('Run failed')).toBeVisible();
  expect(screen.getByText(/something new can be missing here/)).toBeVisible();
  list.mockResolvedValue([]);
  await act(look);
  expect(screen.getByRole('heading', { name: 'All caught up' })).toBeVisible();
});

it.each(['listWaitingRecords', 'listOutsideActions'] as const)(
  'does not say that all is done while %s got no answer',
  async (question) => {
    vi.spyOn(backend, question).mockImplementation(late);
    useAppStore.setState({ view: 'inbox', notifications: [], notificationsLate: false });
    render(<InboxView />);
    expect(
      await screen.findByRole('heading', { name: 'Nothing is known yet' }),
    ).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'All caught up' })).toBeNull();
  },
);

it('keeps the progress of a run on Home when an answer is late', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const workflow = createEmptyWorkflow('Weekly report');
  workflow.nodes.push(
    { id: 'draft', type: 'agent', label: 'Draft', position: { x: 0, y: 0 }, config: {} },
    { id: 'edit', type: 'agent', label: 'Edit', position: { x: 0, y: 0 }, config: {} },
  );
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue(workflow);
  const row = (nodeId: string, status: string): StoredNodeResult =>
    ({ id: nodeId, nodeId, status, startedAt: '' }) as unknown as StoredNodeResult;
  const results = vi
    .spyOn(backend, 'getRunResults')
    .mockResolvedValue([row('draft', 'succeeded'), row('edit', 'running')]);
  useAppStore.setState({ runs: [run('live', 'running')], runsCurrent: true });
  render(<HomeView />);
  const live = screen.getByRole('region', { name: /Running now/ });
  expect(await within(live).findByText('1 of 2 steps done · Edit')).toBeVisible();
  results.mockImplementation(late);
  const before = results.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(7_000));
  expect(results.mock.calls.length).toBeGreaterThan(before);
  expect(within(live).getByText('1 of 2 steps done · Edit')).toBeVisible();
  expect(within(live).getByText(/has not answered yet/)).toBeVisible();
  // As rarely as the connection wants it, also for what starts by itself.
  delay = 300_000;
  const schedules = vi.spyOn(backend, 'listSchedules');
  results.mockClear();
  await act(() => vi.advanceTimersByTimeAsync(120_000));
  expect(schedules).not.toHaveBeenCalled();
  expect(results).not.toHaveBeenCalled();
});

it('looks at the first task again as soon as the connection is quick', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  useAppStore.setState({
    tools: [],
    toolsChecked: true,
    builtinTemplates: builtinTemplates(),
    firstResultOpen: true,
    view: 'home',
  });
  const answer = vi.spyOn(backend, 'getRun');
  render(<FirstResult />);
  await user.click(await screen.findByRole('button', { name: 'Something else' }));
  await user.click(screen.getByRole('button', { name: 'Show me what it can do' }));
  await user.click(
    await screen.findByRole('button', { name: 'Look at a folder or this computer' }),
  );
  answer.mockImplementation(late);
  delay = 300_000;
  await user.click(screen.getByRole('button', { name: 'Check this computer' }));
  expect(await screen.findByText('The computer is slow.')).toBeVisible();
  const asked = answer.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(answer).toHaveBeenCalledTimes(asked);
  answer.mockRestore();
  delay = 0;
  await act(() => vi.advanceTimersByTimeAsync(3_000));
  await waitFor(() => expect(screen.queryByText('The computer is slow.')).toBeNull());
});

it('keeps the older runs that a search found', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const recent = run('recent', 'failed');
  vi.spyOn(backend, 'listRuns').mockResolvedValue([recent]);
  const search = vi.spyOn(backend, 'searchRuns').mockResolvedValue([
    recent,
    { ...run('older', 'failed'), startedAt: '2026-01-01T10:00:00Z' },
    // Deleted meanwhile, so the recent runs do not have it any more.
    { ...run('deleted', 'failed'), startedAt: '2099-01-01T10:00:00Z' },
  ]);
  useAppStore.setState({ runs: [recent], view: 'runs', activeRunId: null });
  render(<RunsView />);
  await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'failed');
  const history = screen.getByRole('region', { name: 'Run history' });
  const rows = (): number => history.querySelectorAll('.run-row').length;
  await waitFor(() => expect(rows()).toBe(3));
  search.mockImplementation(late);
  const before = search.mock.calls.length;
  // What the recent runs say is newer: one more failed, and one did not.
  const again = { ...recent, status: 'running' as const };
  vi.spyOn(backend, 'listRuns').mockResolvedValue([run('new', 'failed'), again]);
  await user.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(search.mock.calls.length).toBeGreaterThan(before));
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(rows()).toBe(2);
  expect(screen.getByText(/something new can be missing here/)).toBeVisible();
  expect(screen.queryByText(/Only recent runs were searched/)).toBeNull();
});

it('asks again for the older runs that did not come', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const many = (count: number): StoredRun[] =>
    Array.from({ length: count }, (_, at) => run(`r${String(at)}`, 'failed'));
  const search = vi.spyOn(backend, 'searchRuns').mockResolvedValue(many(100));
  vi.spyOn(backend, 'listRuns').mockResolvedValue(many(1));
  useAppStore.setState({ runs: many(1), view: 'runs', activeRunId: null });
  render(<RunsView />);
  await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'failed');
  const older = await screen.findByRole('button', { name: 'Show older runs' });
  search.mockImplementation(late);
  await user.click(older);
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(older).toBeEnabled();
  search.mockResolvedValue(many(120));
  await user.click(older);
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(search).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 200 }));
  const history = screen.getByRole('region', { name: 'Run history' });
  expect(history.querySelectorAll('.run-row')).toHaveLength(120);
});

it('does not call the Inbox done while something is left to look at', async () => {
  const action: OutsideAction = {
    id: 1,
    runId: 'r',
    workflowId: 'wf',
    workflowName: 'Weekly report',
    nodeId: 'send',
    step: 'Send it',
    visit: 1,
    part: '',
    kind: 'message',
    target: 'Phone',
    account: '',
    title: '',
    content: 'Hello',
    revision: '',
    state: 'uncertain',
    proof: 'none',
    externalId: '',
    url: '',
    problem: 'No answer came.',
    approvalId: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  vi.spyOn(backend, 'listOutsideActions').mockResolvedValue([action]);
  render(<InboxView />);
  expect(await screen.findByRole('heading', { name: 'Did this happen?' })).toBeVisible();
  expect(screen.queryByRole('heading', { name: 'All caught up' })).toBeNull();
  vi.spyOn(backend, 'listNotifications').mockImplementation(late);
  await act(() => useAppStore.getState().refreshNotifications());
  expect(screen.getByText(/something new can be missing here/)).toBeVisible();
});

it('never says that nothing runs or waits while that is not known', async () => {
  const active = vi.spyOn(backend, 'listActiveRuns').mockResolvedValue([]);
  const look = (): Promise<void> =>
    useAppStore
      .getState()
      .refreshActiveRuns()
      .catch(() => undefined);
  useAppStore.setState({ runsCurrent: true, runs: [run('done', 'succeeded')] });
  render(<HomeView />);
  await act(look);
  expect(screen.getByText('Nothing is running.')).toBeVisible();
  expect(screen.getByText('All clear.')).toBeVisible();
  active.mockImplementation(late);
  await act(look);
  expect(screen.queryByText(/Nothing (is )?running/)).toBeNull();
  expect(screen.queryByText('All clear.')).toBeNull();
  // One that works for days is not among the recent runs. It stays in view.
  active.mockResolvedValue([run('long', 'running')]);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue(null);
  await act(look);
  active.mockImplementation(late);
  await act(look);
  expect(useAppStore.getState().activeRuns).toHaveLength(1);
});
