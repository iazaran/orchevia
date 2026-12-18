import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import * as backend from '../lib/backend';
import { useAppStore } from '../store';
import type { StoredRun, StoredNodeResult } from '../lib/workflow';
import type { Schedule } from '../lib/scheduler';
import { HomeView } from './HomeView';
import { RunsView } from './RunsView';
import { App } from '../App';

const state = useAppStore.getState;
const seen = Date.now() - 120000;
const run: StoredRun = {
  id: 'progress',
  workflowId: 'example',
  startedAt: new Date(seen).toISOString(),
  status: 'running',
};
const paused: StoredRun = { ...run, id: 'waiting', status: 'paused' };
const finished: StoredRun = {
  ...run,
  id: 'done',
  status: 'succeeded',
  finishedAt: new Date(seen + 1000).toISOString(),
};
const schedule: Schedule = {
  id: 'first',
  name: 'Expired morning slot',
  workflowId: 'example',
  kind: { kind: 'daily', hour: 9, minute: 0 },
  timezone: 'UTC',
  enabled: true,
  trusted: true,
  missedPolicy: 'skip',
  nextRunAt: new Date(seen).toISOString(),
};
function delayed<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function seed(): ReturnType<typeof backend.__setMockBackendForTests> {
  const mock = backend.__setMockBackendForTests();
  vi.spyOn(mock, 'listRuns').mockResolvedValue([run, paused, finished]);
  vi.spyOn(mock, 'listActiveRuns').mockResolvedValue([run, paused]);
  vi.spyOn(mock, 'listSchedules').mockResolvedValue([schedule]);
  vi.spyOn(mock, 'listWatchers').mockResolvedValue([]);
  useAppStore.setState({
    runs: [run, paused, finished],
    activeRuns: [run, paused],
    activeRunId: null,
    runResults: {},
    runResultStatus: {},
    schedules: [schedule],
    watchers: [],
    view: 'home',
  });
  return mock;
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useAppStore.setState(useAppStore.getInitialState(), true);
});
it('keeps the account reachable and suppresses stale badges and spent schedules on a cold offline open', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  const mock = seed();
  await mock.setSetting('onboarding.completed', '1');
  const devices = vi.fn();
  vi.spyOn(backend, 'pairedBrowser').mockReturnValue({
    status: () => 'Offline · Queued in this browser · 1',
    subscribe: () => () => {},
    email: 'owner@example.test',
    device: 'Studio',
    scope: 'test',
    devices,
    invoke: vi.fn(),
    recover: vi.fn(),
    dismiss: vi.fn(),
  });
  state().setPairedConnection(false, seen);
  render(<App />);
  const entry = await screen.findByRole('button', { name: 'Account & sync' });
  expect(screen.getByText('owner@example.test')).toBeVisible();
  expect(screen.getByText(/Last contact/)).toBeVisible();
  expect(
    within(screen.getByRole('navigation', { name: 'Primary' })).getByRole('button', {
      name: 'Runs',
    }),
  ).toBeVisible();
  expect(screen.queryByRole('img', { name: 'Live run' })).toBeNull();
  expect(
    screen.queryByText(/1 running|nothing running|next run:|1 waiting for you/i),
  ).toBeNull();
  expect(screen.getByText('Run status unavailable')).toBeVisible();
  expect(screen.getAllByText('Unconfirmed').length).toBeGreaterThan(0);
  expect(
    within(screen.getByRole('region', { name: 'Recent runs' })).getByText('Succeeded'),
  ).toBeVisible();
  fireEvent.click(entry);
  fireEvent.click(screen.getByRole('button', { name: /Account & sync · Studio/ }));
  expect(devices).toHaveBeenCalledTimes(2);
});
it('keeps snapshots unconfirmed until each resource is refreshed and ignores late reads from a previous connection', async () => {
  const mock = seed();
  state().setPairedConnection(true, seen);
  await Promise.all([
    state().refreshRuns(),
    state().refreshActiveRuns(),
    state().refreshAutomations(),
  ]);
  render(<HomeView />);
  expect(screen.getByText('1 running')).toBeVisible();
  expect(screen.queryByText(/Next run: Expired/)).toBeNull();
  const old = delayed<StoredRun[]>();
  vi.spyOn(mock, 'listRuns').mockReturnValueOnce(old.promise);
  const oldRead = state().refreshRuns();
  act(() => state().setPairedConnection(false, seen));
  expect(screen.queryByText('1 running')).toBeNull();
  expect(screen.queryByRole('img', { name: 'Live run' })).toBeNull();
  expect(state().activeRuns).toHaveLength(0);
  act(() => state().setPairedConnection(true, seen + 120000));
  await act(async () => {
    old.resolve([run]);
    await oldRead;
  });
  expect(state().runsCurrent).toBe(false);
  expect(state().runs).toHaveLength(3);
  await act(async () => state().refreshRuns());
  expect(screen.getByText('1 running')).toBeVisible();
  expect(state().automationsCurrent).toBe(false);
  await act(async () => state().refreshAutomations());
  expect(state().automationsCurrent).toBe(true);
  vi.spyOn(mock, 'listRuns').mockRejectedValueOnce(new Error('timeout'));
  await act(async () => {
    await expect(state().refreshRuns()).rejects.toThrow('timeout');
  });
  expect(screen.queryByText('1 running')).toBeNull();
});
it('hides cached live details and approvals through reconnect until fresh results arrive', async () => {
  const mock = seed();
  const gate: StoredNodeResult = {
    id: 1,
    runId: paused.id,
    nodeId: 'gate',
    status: 'paused',
    stdout: '',
    stderr: '',
    startedAt: paused.startedAt,
  };
  vi.spyOn(mock, 'getRunWorkflow').mockResolvedValue(null);
  vi.spyOn(mock, 'getRunResults').mockResolvedValue([gate]);
  state().setPairedConnection(true, seen);
  await state().refreshRuns();
  await state().selectRun(paused.id);
  render(<RunsView />);
  await screen.findByRole('button', { name: 'Approve & continue' });
  act(() => state().setPairedConnection(false, seen));
  const details = screen.getByRole('region', { name: 'Run details' });
  expect(within(details).getByText(/Last known · paused/i)).toBeVisible();
  expect(screen.queryByText(/so far/i)).toBeNull();
  expect(screen.queryByRole('img', { name: 'Live run' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Cancel run' })).toBeNull();
  const next = delayed<StoredNodeResult[]>();
  vi.spyOn(mock, 'getRunResults').mockReturnValue(next.promise);
  await act(async () => {
    state().setPairedConnection(true, Date.now());
    await Promise.resolve();
  });
  expect(screen.queryByRole('button', { name: 'Approve & continue' })).toBeNull();
  await act(async () => {
    next.resolve([gate]);
    await next.promise;
  });
  expect(await screen.findByRole('button', { name: 'Approve & continue' })).toBeEnabled();
});
