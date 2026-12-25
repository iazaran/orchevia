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

  // Recover behind the account dialog even if fallback only signals once.
  const modal = document.createElement('div');
  modal.setAttribute('aria-modal', 'true');
  document.body.append(modal);
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  try {
    await act(async () => {
      state().setPairedConnection(true, Date.now());
      window.dispatchEvent(new Event('orchevia-workspace-changed'));
      await Promise.resolve();
    });
    expect(state().runsCurrent).toBe(false);
    hidden.mockReturnValue(false);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    expect(state().runsCurrent).toBe(true);
    expect(state().automationsCurrent).toBe(true);
    expect(state().activeRuns).toHaveLength(2);
    await act(async () => {
      state().setPairedConnection(false, seen);
      state().setPairedConnection(true, Date.now());
      window.dispatchEvent(new Event('orchevia-workspace-changed'));
      await Promise.resolve();
    });
    expect(state().runsCurrent).toBe(true);
    expect(state().automationsCurrent).toBe(true);
  } finally {
    modal.remove();
  }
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
it('accepts cached history across offline heartbeats without treating it as live', async () => {
  const mock = seed();
  state().setPairedConnection(false, seen);
  const read = delayed<StoredRun[]>();
  vi.spyOn(mock, 'listRuns').mockReturnValueOnce(read.promise);
  const pending = state().refreshRuns();
  state().setPairedConnection(false, seen + 10000);
  read.resolve([finished]);
  await pending;
  expect(state().pairedLastSeen).toBe(seen + 10000);
  expect(state().runs).toEqual([finished]);
  expect(state().runsCurrent).toBe(false);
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

it('keeps the steps in view while newer ones are late, and allows nothing', async () => {
  const mock = seed();
  const step: StoredNodeResult = {
    id: 1,
    runId: paused.id,
    nodeId: 'gate',
    status: 'paused',
    stdout: '',
    stderr: '',
    startedAt: paused.startedAt,
  };
  vi.spyOn(mock, 'getRunWorkflow').mockResolvedValue(null);
  const results = vi.spyOn(mock, 'getRunResults').mockResolvedValue([step]);
  const decide = vi.spyOn(mock, 'approveRun');
  state().setPairedConnection(true, seen);
  await state().refreshRuns();
  await state().selectRun(paused.id);
  render(<RunsView />);
  const approve = await screen.findByRole('button', { name: 'Approve & continue' });
  results.mockRejectedValueOnce(new Error('late'));
  await act(async () => {
    await expect(state().selectRun(paused.id)).rejects.toThrow('late');
  });
  expect(approve).toBeVisible();
  expect(approve.closest('[inert]')).not.toBeNull();
  fireEvent.click(approve);
  expect(decide).not.toHaveBeenCalled();
  expect(screen.getByText(/Last known · paused/i)).toBeVisible();
  expect(screen.getByText('Waiting for updated steps from the computer.')).toBeVisible();
  await act(async () => state().selectRun(paused.id));
  expect(screen.queryByText(/Last known/)).toBeNull();
  expect(approve.closest('[inert]')).toBeNull();
  // Also after a look at another run.
  await act(async () => state().selectRun('another'));
  results.mockRejectedValueOnce(new Error('late'));
  await act(async () => {
    await expect(state().selectRun(paused.id)).rejects.toThrow('late');
  });
  expect(screen.getByText(/Last known · paused/i)).toBeVisible();
});

it('keeps a loaded final report visible offline without persisting new step data', async () => {
  const mock = seed();
  vi.spyOn(mock, 'getRunWorkflow').mockResolvedValue(null);
  const results = vi.spyOn(mock, 'getRunResults').mockResolvedValue([]);
  state().setPairedConnection(true, seen);
  await state().refreshRuns();
  await state().selectRun(finished.id);
  render(<RunsView />);
  const details = screen.getByRole('region', { name: 'Run details' });
  await within(details).findByText('Succeeded');
  results.mockClear();
  act(() => state().setPairedConnection(false, seen));
  expect(within(details).getByText('Succeeded')).toBeVisible();
  expect(results).not.toHaveBeenCalled();
  cleanup();
  render(<RunsView />);
  expect(await screen.findByText(/Reconnect the computer to check/)).toBeVisible();
  expect(results).not.toHaveBeenCalled();
});

it('keeps the spend limit draft but blocks submission during failed polls and disconnects', async () => {
  const mock = seed();
  const spendRun = {
    ...paused,
    execution: { options: {}, spendPause: { id: 3, reportedUsd: 2 } },
  };
  vi.spyOn(mock, 'listRuns').mockResolvedValue([spendRun]);
  vi.spyOn(mock, 'getRunWorkflow').mockResolvedValue(null);
  vi.spyOn(mock, 'getRunResults').mockResolvedValue([]);
  state().setPairedConnection(true, seen);
  await state().refreshRuns();
  await state().selectRun(spendRun.id);
  render(<RunsView />);
  fireEvent.click(await screen.findByRole('button', { name: 'Decide about the limit' }));
  const input = screen.getByLabelText('New limit of the API value in USD');
  fireEvent.change(input, { target: { value: '13' } });
  vi.spyOn(mock, 'listRuns').mockRejectedValueOnce(new Error('timeout'));
  await act(async () => {
    await expect(state().refreshRuns()).rejects.toThrow('timeout');
  });
  expect(screen.getByLabelText('New limit of the API value in USD')).toHaveValue(13);
  expect(screen.getByRole('button', { name: 'Checking run…' })).toBeDisabled();
  await act(async () => {
    await state().refreshRuns();
    await state().selectRun(spendRun.id);
  });
  expect(screen.getByLabelText('New limit of the API value in USD')).toHaveValue(13);
  expect(screen.getByRole('button', { name: 'Continue run' })).toBeEnabled();
  act(() => state().setPairedConnection(false, seen));
  expect(screen.getByLabelText('New limit of the API value in USD')).toHaveValue(13);
  expect(screen.getByRole('button', { name: 'Checking run…' })).toBeDisabled();
  const reconnect = delayed<StoredNodeResult[]>();
  vi.spyOn(mock, 'getRunResults').mockReturnValue(reconnect.promise);
  await act(async () => {
    state().setPairedConnection(true, Date.now());
    await Promise.resolve();
  });
  expect(screen.getByRole('button', { name: 'Checking run…' })).toBeDisabled();
  await act(async () => {
    reconnect.resolve([]);
    await reconnect.promise;
  });
  expect(screen.getByLabelText('New limit of the API value in USD')).toHaveValue(13);
  expect(await screen.findByRole('button', { name: 'Continue run' })).toBeEnabled();
});
