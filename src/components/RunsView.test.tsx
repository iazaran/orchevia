import { afterEach, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { __setMockBackendForTests, getBackend, type Backend } from '../lib/backend';
import { createDefaultProfile, type AgentProfile } from '../lib/agents';
import { doTask } from '../lib/do-once';
import { setLanguage, setWordsForTests } from '../lib/language';
import { setUiMode } from '../lib/ui-mode';
import { useAppStore } from '../store';
import type { GroupedFinding } from '../lib/scheduler';
import type {
  RunStatus,
  StoredNodeResult,
  StoredRun,
  StoredWorkflow,
  Workflow,
} from '../lib/workflow';
import { createEmptyWorkflow, NODE_KIND_META } from '../lib/workflow';
import { runMatches } from '../lib/run-search';
import { WELCOME_REPLY } from '../test/welcome-reply';
import { ConfirmHost } from './ConfirmDialog';
import { RunsView } from './RunsView';
import { emptyUsageSummary } from '../lib/usage';

const originalShowRunOverlay = useAppStore.getState().showRunOverlay;

afterEach(() => {
  useAppStore.setState({ showRunOverlay: originalShowRunOverlay });
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('opens finished runs on the canvas through exact snapshot navigation', async () => {
  const backend = __setMockBackendForTests();
  vi.spyOn(backend, 'listRuns').mockImplementation(() =>
    Promise.resolve(useAppStore.getState().runs),
  );
  const showRunOverlay = vi.fn().mockResolvedValue(undefined);
  useAppStore.setState({
    runs: [
      {
        id: 'finished-run',
        workflowId: 'wf',
        status: 'succeeded',
        startedAt: new Date().toISOString(),
      },
    ],
    activeRunId: 'finished-run',
    runResults: { 'finished-run': [] },
    workflows: [],
    profiles: [],
    showRunOverlay,
  });
  render(<RunsView />);
  const history = screen.getByRole('region', { name: 'Run history' });
  const details = screen.getByRole('region', { name: 'Run details' });
  expect(history).toHaveAttribute('tabindex', '0');
  expect(details).toHaveAttribute('tabindex', '0');
  expect(history).not.toContainElement(details);
  act(() => setUiMode('simple'));
  try {
    expect(
      (await within(details).findByText('Run ID')).nextElementSibling,
    ).toHaveTextContent('finished-run');
  } finally {
    act(() => setUiMode('advanced'));
  }
  expect(details).toContainElement(
    await screen.findByRole('button', { name: 'Show on the map' }),
  );
  await userEvent.setup().click(screen.getByRole('button', { name: 'Show on the map' }));
  expect(showRunOverlay).toHaveBeenCalledWith('finished-run');
  expect(screen.queryByRole('button', { name: 'Cancel run' })).toBeNull();
});

it('disables duplicate decisions and displays approval failures', async () => {
  const backend = __setMockBackendForTests();
  vi.spyOn(backend, 'listRuns').mockImplementation(() =>
    Promise.resolve(useAppStore.getState().runs),
  );
  vi.spyOn(backend, 'getRunResults').mockImplementation((id) =>
    Promise.resolve(useAppStore.getState().runResults[id] ?? []),
  );
  let rejectRequest: (reason: Error) => void = () => {};
  const approve = vi.spyOn(backend, 'approveRun').mockImplementation(
    () =>
      new Promise<void>((_, reject) => {
        rejectRequest = reject;
      }),
  );
  useAppStore.setState({
    runs: [
      {
        id: 'paused-run',
        workflowId: 'wf',
        status: 'paused',
        startedAt: new Date().toISOString(),
      },
    ],
    activeRunId: 'paused-run',
    runResults: {
      'paused-run': [
        {
          id: 7,
          runId: 'paused-run',
          nodeId: 'gate',
          status: 'paused',
          stdout: '',
          stderr: '',
          startedAt: new Date().toISOString(),
        },
      ],
    },
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Approve & continue' }));
  expect(screen.getByRole('button', { name: 'Reject' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Cancel run' })).toBeDisabled();
  expect(approve).toHaveBeenCalledTimes(1);
  expect(approve).toHaveBeenCalledWith('paused-run', true, undefined, 7);
  const cancel = vi.spyOn(backend, 'cancelRun').mockResolvedValue(true);
  act(() => {
    useAppStore.setState({
      runs: useAppStore.getState().runs.map((run) => ({ ...run, status: 'running' })),
    });
  });
  expect(screen.getByRole('button', { name: 'Cancel run' })).toBeEnabled();
  await user.click(screen.getByRole('button', { name: 'Cancel run' }));
  expect(cancel).toHaveBeenCalledTimes(1);
  rejectRequest(new Error('Run is no longer paused.'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Run is no longer paused.');
});

it.each([
  { what: 'waits for the person', status: 'paused' as const, minutes: 0, asks: true },
  { what: 'worked for a while', status: 'running' as const, minutes: 3, asks: true },
  { what: 'only just started', status: 'running' as const, minutes: 1, asks: false },
])('cancels a run that $what: asks first is $asks', async ({ status, minutes, asks }) => {
  const backend = __setMockBackendForTests();
  const run: StoredRun = {
    id: 'long',
    workflowId: 'wf',
    status,
    startedAt: new Date(Date.now() - minutes * 60_000).toISOString(),
  };
  vi.spyOn(backend, 'listRuns').mockResolvedValue([run]);
  vi.spyOn(backend, 'getRunResults').mockResolvedValue([]);
  const cancel = vi.spyOn(backend, 'cancelRun').mockResolvedValue(true);
  useAppStore.setState({
    runs: [run],
    activeRunId: run.id,
    runResults: { long: [] },
    workflows: [],
    profiles: [],
  });
  render(
    <>
      <RunsView />
      <ConfirmHost />
    </>,
  );
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Cancel run' }));
  if (asks) {
    const question = await screen.findByRole('alertdialog', { name: 'Cancel this run?' });
    expect(cancel).not.toHaveBeenCalled();
    await user.click(within(question).getByRole('button', { name: 'Keep the run' }));
    expect(cancel).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Cancel run' }));
    const again = await screen.findByRole('alertdialog', { name: 'Cancel this run?' });
    await user.click(within(again).getByRole('button', { name: 'Cancel run' }));
  }
  await waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
  expect(cancel).toHaveBeenCalledWith('long');
});

it('does not look up the workflow of a run from a file, which has its name', async () => {
  const backend = __setMockBackendForTests();
  const base = { status: 'succeeded' as const, startedAt: '2026-12-28T10:00:00Z' };
  const runs = [
    {
      ...base,
      id: 'from-file',
      workflowId: 'file:1',
      execution: { options: {}, file: { name: 'Offers' } },
    },
    { ...base, id: 'deleted', workflowId: 'gone' },
  ] as StoredRun[];
  vi.spyOn(backend, 'listRuns').mockResolvedValue(runs);
  const look = vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue(null);
  useAppStore.setState({ runs, activeRunId: null, runResults: {}, workflows: [] });
  render(<RunsView />);
  expect(await screen.findByText('Offers')).toBeVisible();
  await waitFor(() => expect(look).toHaveBeenCalledWith('deleted'));
  expect(look).not.toHaveBeenCalledWith('from-file');
});

it('promotes the successful snapshot command with run evidence only', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const workflow = (await backend.listWorkflows())[0]?.definition;
  if (!workflow) throw new Error('fixture');
  workflow.defaults = { repoDir: '/project' };
  workflow.nodes.push({
    id: 'verified-command',
    type: 'command',
    label: 'Tests',
    position: { x: 0, y: 0 },
    config: { executable: 'sh', args: ['-c', 'make test'] },
  });
  const run = {
    id: 'verified-run',
    workflowId: workflow.id,
    status: 'succeeded' as const,
    startedAt: new Date().toISOString(),
    inputs: {},
  };
  const result = {
    id: 1,
    runId: run.id,
    nodeId: 'verified-command',
    status: 'succeeded',
    stdout: 'private log',
    stderr: '',
    startedAt: run.startedAt,
  };
  vi.spyOn(backend, 'listRuns').mockResolvedValue([run]);
  vi.spyOn(backend, 'getRun').mockResolvedValue(run);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue(workflow);
  vi.spyOn(backend, 'getRunResults').mockResolvedValue([result]);
  useAppStore.setState({
    runs: [run],
    activeRunId: run.id,
    runResults: { [run.id]: [result] },
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  const user = userEvent.setup();
  // The playbook control sits inside its own step's card, folded away.
  await user.click(await screen.findByText('Save this command to the project playbook…'));
  const save = screen.getByRole('button', { name: 'Save command to playbook' });
  expect(save.closest('.run-step')).toHaveTextContent('Tests');
  const card = save.closest<HTMLElement>('.run-step');
  expect(card?.style.getPropertyValue('--node-accent')).toBe(
    NODE_KIND_META.command.accent,
  );
  expect(card?.querySelector('.status-pill')).toHaveClass('status-succeeded');
  expect(screen.getByLabelText("Save it as the project's")).toHaveValue('testCommand');
  await user.click(save);
  expect(await screen.findByText(/Saved verified command/)).toBeInTheDocument();
  const context = await backend.getProjectMemoryContext('/project');
  expect(context.text).toContain('make test');
  expect(context.text).toContain('verified-run');
  expect(context.text).not.toContain('private log');
  act(() => useAppStore.setState({ runs: [{ ...run, status: 'failed' }] }));
  expect(screen.queryByRole('button', { name: 'Save command to playbook' })).toBeNull();
});

it('offers the playbook only for test, lint and build steps, preselecting the field', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const workflow = (await backend.listWorkflows())[0]?.definition;
  if (!workflow) throw new Error('fixture');
  workflow.defaults = { repoDir: '/project' };
  for (const [id, label] of [
    ['lint', 'Lint the code'],
    ['setup', 'Create ticket worktree and branch'],
  ] as const)
    workflow.nodes.push({
      id,
      type: 'command',
      label,
      position: { x: 0, y: 0 },
      config: { executable: 'sh', args: ['-c', `make ${id}`] },
    });
  const run = {
    id: 'labelled-run',
    workflowId: workflow.id,
    status: 'succeeded' as const,
    startedAt: new Date().toISOString(),
    inputs: {},
  };
  const results = ['setup', 'lint'].map((nodeId, i) => ({
    id: i + 1,
    runId: run.id,
    nodeId,
    status: 'succeeded',
    stdout: '',
    stderr: '',
    startedAt: run.startedAt,
  }));
  vi.spyOn(backend, 'listRuns').mockResolvedValue([run]);
  vi.spyOn(backend, 'getRun').mockResolvedValue(run);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue(workflow);
  vi.spyOn(backend, 'getRunResults').mockResolvedValue(results);
  useAppStore.setState({
    runs: [run],
    activeRunId: run.id,
    runResults: { [run.id]: results },
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  const user = userEvent.setup();
  const offers = await screen.findAllByText('Save this command to the project playbook…');
  expect(offers).toHaveLength(1);
  expect(offers[0]?.closest('.run-step')).toHaveTextContent('Lint the code');
  await user.click(offers[0]!);
  expect(screen.getByLabelText("Save it as the project's")).toHaveValue('lintCommand');
  await user.click(screen.getByRole('button', { name: 'Save command to playbook' }));
  expect(await screen.findByText(/Saved verified command/)).toBeInTheDocument();
  const context = await backend.getProjectMemoryContext('/project');
  expect(context.text).toMatch(/lint[^\n]*make lint/i);
});

it('shows the argv a script step ran and promotes the command that runs it', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const workflow = (await backend.listWorkflows())[0]?.definition;
  if (!workflow) throw new Error('fixture');
  workflow.defaults = { repoDir: '/project' };
  workflow.nodes.push({
    id: 'script',
    type: 'command',
    label: 'Tests',
    position: { x: 0, y: 0 },
    config: { scriptFile: 'scripts/test.sh', args: ['--all'] },
  });
  const run = {
    id: 'script-run',
    workflowId: workflow.id,
    status: 'succeeded' as const,
    startedAt: new Date().toISOString(),
    inputs: {},
  };
  const result = {
    id: 1,
    runId: run.id,
    nodeId: 'script',
    status: 'succeeded',
    stdout: 'ok',
    stderr: '',
    startedAt: run.startedAt,
    structuredJson: JSON.stringify({ command: 'bash /project/scripts/test.sh --all' }),
  };
  vi.spyOn(backend, 'listRuns').mockResolvedValue([run]);
  vi.spyOn(backend, 'getRun').mockResolvedValue(run);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue(workflow);
  vi.spyOn(backend, 'getRunResults').mockResolvedValue([result]);
  useAppStore.setState({
    runs: [run],
    activeRunId: run.id,
    runResults: { [run.id]: [result] },
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  const ran = await screen.findByText('bash /project/scripts/test.sh --all');
  expect(ran.closest('.run-step-command')).toHaveTextContent(/^Ran/);
  const user = userEvent.setup();
  await user.click(screen.getByText('Save this command to the project playbook…'));
  await user.click(screen.getByRole('button', { name: 'Save command to playbook' }));
  expect(await screen.findByText(/Saved verified command/)).toBeInTheDocument();
  // The playbook keeps the portable, repository-relative command.
  const context = await backend.getProjectMemoryContext('/project');
  expect(context.text).toContain('bash scripts/test.sh --all');
});

it('refreshes on every Runs entry and preserves the selected run with current results', async () => {
  const backend = __setMockBackendForTests();
  const oldRun = {
    id: 'selected',
    workflowId: 'wf',
    status: 'succeeded' as const,
    startedAt: '2026-10-05T13:00:00Z',
  };
  const nextRun = { ...oldRun, id: 'new-run' };
  const list = vi.spyOn(backend, 'listRuns').mockResolvedValue([oldRun]);
  const recorded = vi.spyOn(backend, 'getRunResults').mockResolvedValue([]);
  useAppStore.setState({
    runs: [],
    activeRunId: oldRun.id,
    runResults: {},
    workflows: [],
    profiles: [],
  });
  const first = render(<RunsView />);
  await waitFor(() => expect(useAppStore.getState().runs).toEqual([oldRun]));
  await waitFor(() => expect(recorded).toHaveBeenCalledWith(oldRun.id));
  first.unmount();
  list.mockResolvedValue([nextRun, oldRun]);
  render(<RunsView />);
  await waitFor(() => expect(useAppStore.getState().runs).toEqual([nextRun, oldRun]));
  expect(list).toHaveBeenCalledTimes(2);
  expect(useAppStore.getState().activeRunId).toBe(oldRun.id);
});

it('reports a failed entry refresh without discarding cached runs', async () => {
  const backend = __setMockBackendForTests();
  vi.spyOn(backend, 'listRuns').mockRejectedValue(new Error('Cannot load current runs'));
  const cached = {
    id: 'cached',
    workflowId: 'wf',
    status: 'succeeded' as const,
    startedAt: '2026-10-05T13:00:00Z',
  };
  useAppStore.setState({
    runs: [cached],
    activeRunId: null,
    runResults: {},
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Cannot load current runs');
  expect(useAppStore.getState().runs).toEqual([cached]);
});

it('keeps one polling request in flight while an entry refresh is pending', async () => {
  vi.useFakeTimers();
  const backend = __setMockBackendForTests();
  const running = {
    id: 'live',
    workflowId: 'wf',
    status: 'running' as const,
    startedAt: '2026-10-05T13:00:00Z',
  };
  let finish: (runs: (typeof running)[]) => void = () => {};
  const list = vi.spyOn(backend, 'listRuns').mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  useAppStore.setState({
    runs: [running],
    activeRunId: null,
    runResults: {},
    workflows: [],
    profiles: [],
  });
  const view = render(<RunsView />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(4500);
  });
  expect(list).toHaveBeenCalledTimes(1);
  await act(async () => {
    finish([running]);
    await Promise.resolve();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1500);
  });
  expect(list).toHaveBeenCalledTimes(2);
  view.unmount();
  await act(async () => {
    finish([running]);
    await Promise.resolve();
  });
});

function liveRun(id: string, status: RunStatus): StoredRun {
  return { id, workflowId: 'wf', status, startedAt: '2026-10-08T10:00:00Z' };
}

function resultRow(runId: string, id: number, status = 'succeeded'): StoredNodeResult {
  return {
    id,
    runId,
    nodeId: `step-${String(id)}`,
    status,
    stdout: `output ${String(id)}`,
    stderr: '',
    startedAt: '2026-10-08T10:00:00Z',
    attempt: 1,
  };
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

it('does not reload a finished selected run while another run stays active', async () => {
  vi.useFakeTimers();
  const backend = __setMockBackendForTests();
  const runs = [liveRun('finished', 'succeeded'), liveRun('other', 'running')];
  const list = vi
    .spyOn(backend, 'listRuns')
    .mockImplementation(() => Promise.resolve(runs));
  const results = vi
    .spyOn(backend, 'getRunResults')
    .mockImplementation((id) => Promise.resolve([resultRow(id, 1)]));
  const findings = vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue(null);
  useAppStore.setState({
    runs,
    activeRunId: 'finished',
    runResults: {},
    runResultStatus: {},
    workflows: [],
    profiles: [],
  });
  const view = render(<RunsView />);
  await advance(6000);
  // Entry refresh plus four polls of the run list; the finished run loads once.
  expect(list).toHaveBeenCalledTimes(5);
  expect(results).toHaveBeenCalledTimes(1);
  expect(findings).toHaveBeenCalledTimes(1);
  // Other runs' cache updates do not refetch the selected run's findings.
  for (let i = 2; i < 7; i++) {
    act(() => {
      useAppStore.setState({
        runResults: {
          ...useAppStore.getState().runResults,
          other: [resultRow('other', i)],
        },
      });
    });
  }
  await advance(0);
  expect(findings).toHaveBeenCalledTimes(1);
  // An explicit refresh still reloads the selected run.
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await advance(0);
  expect(results).toHaveBeenCalledTimes(2);
  view.unmount();
  await advance(6000);
  expect(list).toHaveBeenCalledTimes(6);
});

it('fetches final results and findings on a terminal transition, then stops polling', async () => {
  vi.useFakeTimers();
  const backend = __setMockBackendForTests();
  let runs = [liveRun('live', 'running')];
  let rows = [resultRow('live', 1, 'running')];
  const list = vi
    .spyOn(backend, 'listRuns')
    .mockImplementation(() => Promise.resolve(runs));
  const results = vi
    .spyOn(backend, 'getRunResults')
    .mockImplementation(() => Promise.resolve(rows));
  const findings = vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue(null);
  useAppStore.setState({
    runs,
    activeRunId: 'live',
    runResults: {},
    runResultStatus: {},
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  await advance(1500);
  expect(results).toHaveBeenCalledTimes(2);
  // Unchanged live results keep their identity: no findings refetch per tick.
  expect(findings).toHaveBeenCalledTimes(1);
  runs = [liveRun('live', 'succeeded')];
  rows = [{ ...resultRow('live', 1), stdout: 'final report' }];
  await advance(1500);
  expect(results).toHaveBeenCalledTimes(3);
  expect(findings).toHaveBeenCalledTimes(2);
  expect(useAppStore.getState().runResults.live?.[0]?.stdout).toBe('final report');
  expect(screen.getAllByText('final report').length).toBeGreaterThan(0);
  const calls = list.mock.calls.length;
  await advance(6000);
  expect(list).toHaveBeenCalledTimes(calls);
  expect(results).toHaveBeenCalledTimes(3);
});

it('waits for final steps when the sidebar sees completion before the Runs poll', async () => {
  vi.useFakeTimers();
  const backend = __setMockBackendForTests();
  let run = liveRun('approval', 'paused');
  const early = { ...resultRow(run.id, 1), stdout: 'First command' };
  const final = { ...resultRow(run.id, 2), stdout: 'Approval received' };
  vi.spyOn(backend, 'listRuns').mockImplementation(() => Promise.resolve([run]));
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue({
    schemaVersion: 6,
    id: 'wf',
    name: 'First Workflow',
    edges: [],
    nodes: [node('step-1', 'command'), node('step-2', 'command')],
  });
  const results = vi
    .spyOn(backend, 'getRunResults')
    .mockResolvedValueOnce([early])
    .mockResolvedValue([early, final]);
  vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  useAppStore.setState({
    runs: [run],
    activeRunId: run.id,
    runResults: {},
    runResultStatus: {},
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  await advance(0);
  expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '1');
  run = liveRun(run.id, 'succeeded');
  await act(async () => useAppStore.getState().refreshRuns());
  expect(screen.queryByRole('region', { name: 'Run report' })).toBeNull();
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.getByText('Updating final steps…')).toBeInTheDocument();
  await advance(1500);
  expect(screen.getByRole('region', { name: 'Run report' })).toHaveTextContent(
    'Approval received',
  );
  // Every step is done, so there is no progress left to show.
  expect(screen.queryByRole('progressbar')).toBeNull();
  expect(screen.getByText('Steps').closest('div')).toHaveTextContent('2');
  // Let the idle poll run. It must reuse the completed steps.
  await advance(10_000);
  expect(results).toHaveBeenCalledTimes(2);
});

it('keeps paused runs and spend pauses current without refetching unchanged findings', async () => {
  vi.useFakeTimers();
  const backend = __setMockBackendForTests();
  const paused = {
    ...liveRun('paused', 'paused'),
    execution: { options: {}, spendPause: { id: 3, reportedUsd: 2 } },
  };
  let rows = [resultRow('paused', 1)];
  vi.spyOn(backend, 'listRuns').mockImplementation(() => Promise.resolve([paused]));
  const results = vi
    .spyOn(backend, 'getRunResults')
    .mockImplementation(() => Promise.resolve(rows));
  const findings = vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue(null);
  useAppStore.setState({
    runs: [paused],
    activeRunId: 'paused',
    runResults: {},
    runResultStatus: {},
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  // Nothing moves in it, so it is read less often than a run that works.
  await advance(4500);
  expect(results).toHaveBeenCalledTimes(1);
  await advance(10_500);
  expect(results).toHaveBeenCalledTimes(4);
  expect(findings).toHaveBeenCalledTimes(1);
  expect(
    screen.getByRole('button', { name: 'Decide about the limit' }),
  ).toBeInTheDocument();
  rows = [...rows, resultRow('paused', 2)];
  await advance(5000);
  expect(findings).toHaveBeenCalledTimes(2);
  expect(screen.getAllByText('output 2').length).toBeGreaterThan(0);
});

it('looks at no run while the window is hidden, and at once when it is seen again', async () => {
  vi.useFakeTimers();
  const backend = __setMockBackendForTests();
  let runs = [liveRun('live', 'running')];
  const list = vi
    .spyOn(backend, 'listRuns')
    .mockImplementation(() => Promise.resolve(runs));
  const results = vi
    .spyOn(backend, 'getRunResults')
    .mockImplementation((id) => Promise.resolve([resultRow(id, 1)]));
  vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue(null);
  useAppStore.setState({
    runs,
    activeRunId: 'live',
    runResults: {},
    runResultStatus: {},
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  await advance(0);
  expect(list).toHaveBeenCalledTimes(1);

  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  await advance(60_000);
  expect(list).toHaveBeenCalledTimes(1);
  expect(results).toHaveBeenCalledTimes(1);

  // It ended in the meantime.
  runs = [liveRun('live', 'succeeded')];
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event('visibilitychange'));
  await advance(0);
  expect(useAppStore.getState().runs[0]?.status).toBe('succeeded');
  expect(results).toHaveBeenCalledTimes(2);
});

it('keeps cached results and reports a failed poll', async () => {
  vi.useFakeTimers();
  const backend = __setMockBackendForTests();
  const runs = [liveRun('live', 'running')];
  vi.spyOn(backend, 'listRuns').mockImplementation(() => Promise.resolve(runs));
  const results = vi
    .spyOn(backend, 'getRunResults')
    .mockResolvedValueOnce([resultRow('live', 1, 'running')])
    .mockRejectedValue(new Error('Results unavailable'));
  vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue(null);
  useAppStore.setState({
    runs,
    activeRunId: 'live',
    runResults: {},
    runResultStatus: {},
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  await advance(1500);
  expect(results).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('alert')).toHaveTextContent('Results unavailable');
  expect(useAppStore.getState().runResults.live?.[0]?.stdout).toBe('output 1');
});

it("never shows a previous run's late findings after switching runs", async () => {
  const backend = __setMockBackendForTests();
  const runs = [liveRun('first', 'succeeded'), liveRun('second', 'succeeded')];
  vi.spyOn(backend, 'listRuns').mockResolvedValue(runs);
  vi.spyOn(backend, 'getRunResults').mockImplementation((id) =>
    Promise.resolve([resultRow(id, id === 'first' ? 1 : 2)]),
  );
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue(null);
  const pending = new Map<string, (value: GroupedFinding[]) => void>();
  vi.spyOn(backend as Backend, 'getRunFindings').mockImplementation(
    (id: string) =>
      new Promise<GroupedFinding[]>((resolve) => {
        pending.set(id, resolve);
      }),
  );
  useAppStore.setState({
    runs,
    activeRunId: 'first',
    runResults: {},
    runResultStatus: {},
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  await waitFor(() => expect(pending.has('first')).toBe(true));
  await act(async () => {
    await useAppStore.getState().selectRun('second');
  });
  await waitFor(() => expect(pending.has('second')).toBe(true));
  const finding = (title: string): GroupedFinding => ({
    finding: {
      fingerprint: title,
      severity: 'P1',
      category: 'bug',
      title,
      explanation: 'details',
      source: 'review',
    },
    sources: ['review'],
  });
  await act(async () => {
    pending.get('second')?.([finding('Second finding')]);
    pending.get('first')?.([finding('First finding')]);
    await Promise.resolve();
  });
  expect(await screen.findByText(/Second finding/)).toBeInTheDocument();
  expect(screen.queryByText(/First finding/)).toBeNull();
});

async function renderLiveOutput(
  text: string,
  structuredJson?: string,
): Promise<StoredNodeResult> {
  const backend = __setMockBackendForTests();
  const run: StoredRun = {
    id: 'live-output',
    workflowId: 'output-wf',
    status: 'running',
    startedAt: new Date().toISOString(),
  };
  const result: StoredNodeResult = {
    id: 501,
    runId: run.id,
    nodeId: 'writer',
    status: 'running',
    stdout: text,
    stderr: '',
    startedAt: run.startedAt,
    ...(structuredJson ? { structuredJson } : {}),
  };
  vi.spyOn(backend, 'listRuns').mockImplementation(() =>
    Promise.resolve(useAppStore.getState().runs),
  );
  vi.spyOn(backend, 'getRunResults').mockImplementation((id) =>
    Promise.resolve(useAppStore.getState().runResults[id] ?? []),
  );
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue({
    schemaVersion: 6,
    id: 'output-wf',
    name: 'Output',
    edges: [],
    nodes: [
      {
        id: 'writer',
        type: 'agent',
        label: 'Writer',
        position: { x: 0, y: 0 },
        config: {},
      },
    ],
  });
  vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  useAppStore.setState({
    runs: [run],
    activeRunId: run.id,
    runResults: { [run.id]: [result] },
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  await screen.findByText('Writer', { selector: '.run-step-title' });
  return result;
}

it('says which AI did a step in the place of another one', async () => {
  const row = await renderLiveOutput('');
  const first = { id: 'a', name: 'Claude' };
  const by = { id: 'b', name: 'Ollama' };
  const why = 'planLimit';
  const raw = 'Claude reached its limit, so the step goes on with Ollama.';
  act(() =>
    useAppStore.setState({
      profiles: [{ ...createDefaultProfile('claude'), ...by }],
      runResults: {
        [row.runId]: [
          {
            ...row,
            status: 'retrying',
            error: raw,
            structuredJson: JSON.stringify({ noAnswer: { why, first, next: by } }),
          },
          {
            ...row,
            id: 502,
            status: 'succeeded',
            stdout: 'Soup.',
            structuredJson: JSON.stringify({ standsIn: { why, first, by } }),
          },
        ],
      },
    }),
  );
  // Once, and not as an error.
  expect(await screen.findAllByText(raw)).toHaveLength(1);
  expect(screen.queryByRole('alert')).toBeNull();
  const did = screen.getByText('Claude reached its limit, so Ollama did this step.');
  expect(did.closest('li')).toHaveTextContent('via Ollama (claude)');
});

it('expands full live output without claiming a count of visual lines', async () => {
  const text = Array.from(
    { length: 30 },
    (_, i) => `Line ${String(i)} ${'long wrapped text '.repeat(30)}`,
  ).join('\n');
  await renderLiveOutput(text);
  fireEvent.click(screen.getByRole('button', { name: 'Collapse Output, step 1' }));
  const expand = screen.getByRole('button', {
    name: 'Show full output of Output, step 1',
  });
  expect(expand).toHaveTextContent('Show full output');
  expect(expand).not.toHaveTextContent('lines');
  fireEvent.click(expand);
  expect(screen.getByRole('region', { name: 'Output, step 1' })).toHaveTextContent(
    'Line 29',
  );
});

it('follows new live output, pauses on scroll-up and resumes explicitly', async () => {
  const result = await renderLiveOutput(
    Array.from({ length: 20 }, (_, i) => `line ${String(i)}`).join('\n'),
  );
  const output = screen.getByRole('region', { name: 'Output, step 1' });
  Object.defineProperties(output, {
    scrollHeight: { value: 1000, configurable: true },
    clientHeight: { value: 200, configurable: true },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Collapse Output, step 1' }));
  fireEvent.click(
    screen.getByRole('button', { name: 'Show full output of Output, step 1' }),
  );
  expect(output.scrollTop).toBe(1000);
  output.scrollTop = 100;
  fireEvent.scroll(output);
  act(() =>
    useAppStore.setState({
      runResults: {
        [result.runId]: [{ ...result, stdout: result.stdout + '\nnewest line' }],
      },
    }),
  );
  expect(output.scrollTop).toBe(100);
  fireEvent.click(screen.getByRole('button', { name: 'Follow latest Output, step 1' }));
  expect(output.scrollTop).toBe(1000);
  Object.defineProperty(output, 'scrollHeight', { value: 1400 });
  act(() =>
    useAppStore.setState({
      runResults: {
        [result.runId]: [
          { ...result, stdout: result.stdout + '\nnewest line\nlast line' },
        ],
      },
    }),
  );
  expect(output.scrollTop).toBe(1400);
});

it('follows expanded agent activity as it streams', async () => {
  const activity = 'tool update\n'.repeat(30);
  const result = await renderLiveOutput('', JSON.stringify({ agentActivity: activity }));
  const output = screen.getByRole('region', { name: 'What the AI did, step 1' });
  Object.defineProperty(output, 'scrollHeight', { value: 900, configurable: true });
  fireEvent.click(
    screen.getByRole('button', { name: 'Show full output of What the AI did, step 1' }),
  );
  expect(output.scrollTop).toBe(900);
  Object.defineProperty(output, 'scrollHeight', { value: 1200 });
  act(() =>
    useAppStore.setState({
      runResults: {
        [result.runId]: [
          {
            ...result,
            structuredJson: JSON.stringify({
              agentActivity: activity + 'last tool result',
            }),
          },
        ],
      },
    }),
  );
  expect(output.scrollTop).toBe(1200);
});

it('places deduplicated findings at their source steps and keeps unknown sources visible', async () => {
  const backend = __setMockBackendForTests();
  const run: StoredRun = {
    id: 'findings-run',
    workflowId: 'wf',
    status: 'running',
    startedAt: new Date().toISOString(),
  };
  const results: StoredNodeResult[] = ['review', 'review', 'review-2'].map(
    (nodeId, i) => ({
      id: 610 + i,
      runId: run.id,
      nodeId,
      status: 'succeeded',
      stdout: '',
      stderr: '',
      startedAt: run.startedAt,
    }),
  );
  const finding = (title: string, sources: string[]): GroupedFinding => ({
    finding: {
      fingerprint: title,
      severity: 'P1',
      category: 'bug',
      title,
      explanation: 'details',
      source: sources[0] ?? '',
      suggestedFix: 'x'.repeat(500),
    },
    sources,
  });
  vi.spyOn(backend, 'listRuns').mockResolvedValue([run]);
  vi.spyOn(backend, 'getRunResults').mockResolvedValue(results);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue({
    schemaVersion: 6,
    id: 'wf',
    name: 'W',
    edges: [],
    nodes: ['review', 'review-2'].map((id) => ({
      id,
      type: 'agent',
      label: id === 'review' ? 'Check the text' : 'Check it again',
      position: { x: 0, y: 0 },
      config: {},
    })),
  });
  vi.spyOn(backend, 'getRunFindings').mockResolvedValue([
    finding('Shared finding', ['review (Claude)', 'review-2 (Codex)']),
    finding('Unknown origin', ['deleted-node']),
  ]);
  useAppStore.setState({
    runs: [run],
    activeRunId: run.id,
    runResults: { [run.id]: results },
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  await screen.findByText('Unknown origin');
  const first = document.getElementById('run-result-610') as HTMLElement;
  const latest = document.getElementById('run-result-611') as HTMLElement;
  const other = document.getElementById('run-result-612') as HTMLElement;
  expect(within(first).queryByText('Shared finding')).toBeNull();
  expect(within(latest).getByText('Shared finding')).toBeInTheDocument();
  expect(within(other).getByText('Shared finding')).toBeInTheDocument();
  expect(screen.getByText('Unknown origin').closest('.run-step')).toBeNull();
  // Steps by their names, and an id only when the step is gone.
  expect(within(latest).getByText(/^Reported by/)).toHaveTextContent(
    'Reported by Check the text (Claude), Check it again (Codex)',
  );
});

it('follows the final output update when a running step finishes', async () => {
  const result = await renderLiveOutput('running output\n'.repeat(20));
  const output = screen.getByRole('region', { name: 'Output, step 1' });
  Object.defineProperty(output, 'scrollHeight', { value: 1800 });
  act(() =>
    useAppStore.setState({
      runResults: {
        [result.runId]: [
          { ...result, status: 'succeeded', stdout: 'final response\n'.repeat(100) },
        ],
      },
    }),
  );
  expect(output.scrollTop).toBe(1800);
});

it('keeps a paused reader in place when the final output arrives', async () => {
  const result = await renderLiveOutput('running output\n'.repeat(20));
  const output = screen.getByRole('region', { name: 'Output, step 1' });
  Object.defineProperties(output, {
    scrollHeight: { value: 1800 },
    clientHeight: { value: 200 },
  });
  output.scrollTop = 100;
  fireEvent.scroll(output);
  act(() =>
    useAppStore.setState({
      runResults: {
        [result.runId]: [
          { ...result, status: 'failed', stdout: 'partial final response\n'.repeat(100) },
        ],
      },
    }),
  );
  expect(output.scrollTop).toBe(100);
});

it('keeps unverified plain-text dollar hints inside collapsed usage details', async () => {
  await renderLiveOutput('cost: $36.7953');
  const hint = screen.getByText(/cost: \$36\.7953/, { selector: '.field-hint' });
  const details = hint.closest('details');
  expect(details).not.toBeNull();
  expect(details).not.toHaveAttribute('open');
  expect(details).toHaveTextContent('not checked');
  expect(details).toHaveTextContent('On a monthly plan you pay the plan fee instead');
});

it('shows refused tool calls and adds the suggested rules to the profile', async () => {
  const backend = __setMockBackendForTests();
  const profile = {
    ...createDefaultProfile('claude'),
    id: 'prof-jira',
    name: 'Ticket reader',
  };
  await backend.saveAgentProfile(profile);
  const run: StoredRun = {
    id: 'refused-run',
    workflowId: 'refused-wf',
    status: 'failed',
    startedAt: new Date().toISOString(),
  };
  const result: StoredNodeResult = {
    id: 801,
    runId: run.id,
    nodeId: 'fetch',
    status: 'failed',
    stdout: 'TICKET_STATUS=none',
    stderr: '',
    error: 'Claude refused 2 tool calls under this profile’s permissions.',
    startedAt: run.startedAt,
    structuredJson: JSON.stringify({
      failureKind: 'permissionDenied',
      permissionDenied: {
        profileId: 'prof-jira',
        denials: [
          {
            toolName: 'mcp__claude_ai_Atlassian_Rovo_2__getJiraIssue',
            toolUseId: 'toolu_1',
            rules: ['mcp__claude_ai_Atlassian_Rovo_2'],
          },
          {
            toolName: 'Bash',
            toolUseId: 'toolu_2',
            detail: 'git status',
            rules: ['Bash(git status *)'],
          },
        ],
        rules: ['mcp__claude_ai_Atlassian_Rovo_2', 'Bash(git status *)'],
      },
    }),
  };
  vi.spyOn(backend, 'listRuns').mockImplementation(() =>
    Promise.resolve(useAppStore.getState().runs),
  );
  vi.spyOn(backend, 'getRunResults').mockImplementation((id) =>
    Promise.resolve(useAppStore.getState().runResults[id] ?? []),
  );
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue({
    schemaVersion: 6,
    id: 'refused-wf',
    name: 'Jira ticket to reviewed PR',
    edges: [],
    nodes: [
      {
        id: 'fetch',
        type: 'agent',
        label: 'Fetch ticket',
        position: { x: 0, y: 0 },
        config: { agentProfileId: 'prof-jira' },
      },
    ],
  });
  vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  useAppStore.setState({
    runs: [run],
    activeRunId: run.id,
    runResults: { [run.id]: [result] },
    workflows: [],
    profiles: [profile],
  });
  const { ConfirmHost } = await import('./ConfirmDialog');
  render(
    <>
      <RunsView />
      <ConfirmHost />
    </>,
  );
  const panel = await screen.findByRole('region', {
    name: 'What the AI was not allowed to do',
  });
  expect(panel).toHaveTextContent('mcp__claude_ai_Atlassian_Rovo_2__getJiraIssue');
  expect(panel).toHaveTextContent('git status');
  expect(screen.getByText('tools refused')).toBeInTheDocument();
  const user = userEvent.setup();
  expect(panel).toHaveTextContent('needs your permission to run “git status');
  await user.click(within(panel).getByRole('button', { name: 'Allow these' }));
  await user.click(
    within(await screen.findByRole('alertdialog')).getByRole('button', {
      name: 'Allow these',
    }),
  );
  await waitFor(async () => {
    const saved = (await backend.listAgentProfiles()).find((p) => p.id === 'prof-jira');
    expect(saved?.permissionLevel).toBe('allowedTools');
    expect(saved?.allowedTools).toEqual([
      'mcp__claude_ai_Atlassian_Rovo_2',
      'Bash(git status *)',
    ]);
  });
  expect(
    await within(panel).findByText(/Ticket reader may do this now/),
  ).toBeInTheDocument();
});

/** A finished run of one AI step with this reply, open on the page. */
async function reportOf(
  stdout: string,
  execution?: StoredRun['execution'],
  /** Its AI, when the page has to know it. */
  ai?: AgentProfile,
): Promise<HTMLElement> {
  const backend = __setMockBackendForTests();
  const run: StoredRun = {
    id: 'result-run',
    workflowId: 'trip-wf',
    status: 'succeeded',
    startedAt: '2026-12-01T09:00:00.000Z',
    finishedAt: '2026-12-01T09:05:00.000Z',
    ...(execution !== undefined && { execution }),
  };
  const results = ['start', 'plan', 'end'].map((nodeId, index): StoredNodeResult => ({
    id: index + 1,
    runId: run.id,
    nodeId,
    status: 'succeeded',
    stdout: nodeId === 'plan' ? stdout : '',
    stderr: '',
    startedAt: run.startedAt,
  }));
  vi.spyOn(backend, 'listRuns').mockResolvedValue([run]);
  vi.spyOn(backend, 'getRunResults').mockResolvedValue(results);
  vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  const place = { position: { x: 0, y: 0 }, config: {} };
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue({
    schemaVersion: 6,
    id: 'trip-wf',
    name: 'Trip',
    nodes: [
      { id: 'start', type: 'start', label: 'Start', ...place },
      {
        id: 'plan',
        type: 'agent',
        label: 'Plan the trip',
        ...place,
        config: { ...(ai !== undefined && { agentProfileId: ai.id }) },
      },
      { id: 'end', type: 'end', label: 'End', ...place },
    ],
    edges: [
      { id: 'a', source: 'start', target: 'plan' },
      { id: 'b', source: 'plan', target: 'end' },
    ],
  });
  useAppStore.setState({
    runs: [run],
    activeRunId: run.id,
    runResults: { [run.id]: results },
    workflows: [],
    profiles: ai === undefined ? [] : [ai],
  });
  render(<RunsView />);
  return screen.findByRole('region', { name: 'Run report' });
}

const LONG_NOTES = `Long research notes about every hotel.\n\n${'The next hotel has a garden, and breakfast is not in the price.\n'.repeat(40)}`;

it('shows only the short result a final AI step ended with, the rest under Open full report', async () => {
  const user = userEvent.setup();
  const report = await reportOf(
    `${LONG_NOTES}\n## Result\n**Booked 3 of 4 hotels.**\n\n| Night | Hotel |\n| --- | --- |\n| 1 | Ritz |`,
  );
  await waitFor(() => expect(report).toHaveTextContent('Booked 3 of 4 hotels.'));
  expect(within(report).getByRole('table')).toHaveTextContent('Ritz');
  expect(report).not.toHaveTextContent('Long research notes');
  await user.click(within(report).getByRole('button', { name: 'Open full report' }));
  expect(await screen.findByRole('dialog')).toHaveTextContent('Long research notes');
});

it.each([
  { kind: 'a saved workflow', execution: undefined },
  {
    kind: 'a task that was done once',
    execution: { options: {}, file: { name: 'Welcome', path: '' } },
  },
])(
  'shows the message that somebody asked for without a click: $kind',
  async ({ execution }) => {
    const report = await reportOf(WELCOME_REPLY, execution);
    await waitFor(() => expect(report).toHaveTextContent('Welcome to the team!'));
    expect(report).toHaveTextContent('The welcome message is written but not sent.');
    expect(within(report).getByRole('table')).toHaveTextContent('Full text above');
  },
);

it('shows a message in a quote without its signs when the reply has nothing else', async () => {
  const [message = ''] = WELCOME_REPLY.split('\n## Result');
  const report = await reportOf(message, {
    options: {},
    file: { name: 'Welcome', path: '' },
  });
  await waitFor(() => expect(report).toHaveTextContent('Welcome to the team!'));
  expect(report.querySelector('blockquote')).toHaveTextContent(/^Hi \[Name\],/);
  expect(report).not.toHaveTextContent('>');
});

/** A task from Home. Earlier versions asked it for a short result at the end. */
const ONCE = { options: {}, file: { name: 'Hotels', path: '' } };

it('shows the short result of an earlier long answer, and never cuts a new one', async () => {
  const reply = `${LONG_NOTES}\n## Result\nThe garden hotel is the best one.`;
  const before = await reportOf(reply, ONCE);
  await waitFor(() =>
    expect(before).toHaveTextContent('The garden hotel is the best one.'),
  );
  expect(before).not.toHaveTextContent('Long research notes');
  cleanup();
  const now = await reportOf(reply, { ...ONCE, wholeAnswer: true });
  await waitFor(() => expect(now).toHaveTextContent('Long research notes'));
  expect(now).toHaveTextContent('The garden hotel is the best one.');
});

it('shows a short answer that is data as it is, without a click', async () => {
  const answer = '{"answer":42,"why":"<b>sum</b>"}';
  const report = await reportOf(answer, { ...ONCE, wholeAnswer: true });
  expect(await within(report).findByText(answer)).toBeVisible();
  expect(report).toHaveTextContent('Last text output, from step 1');
  expect(report.querySelector('b')).toBeNull();
  cleanup();
  const many = JSON.stringify(Array.from({ length: 900 }, (_, index) => index));
  const long = await reportOf(many, { ...ONCE, wholeAnswer: true });
  await waitFor(() =>
    expect(long).toHaveTextContent('The full report has the output from step 1'),
  );
  expect(long).not.toHaveTextContent('[0,1,2');
  cleanup();
  // The data of a workflow is for its next step.
  const workflow = await reportOf(answer);
  await waitFor(() => expect(workflow).toHaveTextContent('The full report has'));
  expect(workflow).not.toHaveTextContent('42');
});

it('links an address that is all of a short result', async () => {
  const report = await reportOf(`${LONG_NOTES}\n## Result\nhttps://example.com/plan`);
  const link = await within(report).findByRole('link', {
    name: 'https://example.com/plan',
  });
  expect(link).toHaveAttribute('href', 'https://example.com/plan');
  expect(report).not.toHaveTextContent('Long research notes');
});

it('makes no link of a plain address with a hidden password', async () => {
  const report = await reportOf(
    'Saved at https://account.test:<password>@service.test/file and https://example.com.',
  );
  const links = await within(report).findAllByRole('link', { name: /^http/ });
  expect(links.map((link) => link.textContent)).toEqual(['https://example.com']);
});

it('does a task from Home again below its answer, and opens the new answer', async () => {
  const backend = __setMockBackendForTests();
  const ai = { ...createDefaultProfile('claude'), name: 'My Claude' };
  await backend.saveAgentProfile(ai);
  const first = await doTask('Write a short welcome.', ai.id);
  const ends = (id: string): Promise<void> =>
    vi.waitFor(async () => expect((await backend.getRun(id))?.status).toBe('succeeded'), {
      timeout: 3_000,
    });
  await ends(first);
  useAppStore.setState({
    runs: await backend.listRuns(),
    activeRunId: first,
    runResults: { [first]: await backend.getRunResults(first) },
    workflows: [],
    profiles: await backend.listAgentProfiles(),
  });
  const user = userEvent.setup();
  render(<RunsView />);
  const field = await screen.findByLabelText('What should be different?');
  const report = screen.getByRole('region', { name: 'Run report' });
  const repeat = screen.getByRole('region', { name: 'Do you need this more often?' });
  const before = Node.DOCUMENT_POSITION_PRECEDING;
  expect(field.compareDocumentPosition(report) & before).toBeTruthy();
  expect(repeat.compareDocumentPosition(field) & before).toBeTruthy();
  await user.type(field, 'In French');
  await user.click(screen.getByRole('button', { name: 'Do it again with this change' }));
  await waitFor(() => expect(useAppStore.getState().activeRunId).not.toBe(first));
  const second = useAppStore.getState().activeRunId ?? '';
  await ends(second);
  const asked = (await backend.getRunWorkflow(second))?.nodes[1]?.config.prompt;
  const [answer] = (await backend.getRunResults(first)).filter(
    (row) => row.stdout !== '',
  );
  expect(asked).toContain(answer?.stdout.trim().slice(0, 40));
  expect(asked).toContain('\n\nIn French\n\n');
  expect((await backend.listRuns()).map((run) => run.id)).toEqual([second, first]);
});

it('offers a change only below a task that is no workflow in the list', async () => {
  const ai = { ...createDefaultProfile('claude'), name: 'My Claude' };
  const field = (): HTMLElement | null =>
    screen.queryByLabelText('What should be different?');
  await reportOf(WELCOME_REPLY, ONCE, ai);
  await waitFor(() => expect(field()).toBeVisible());
  const definition = await getBackend().getRunWorkflow('result-run');
  if (!definition) throw new Error('fixture');
  // Kept meanwhile: it is changed as a workflow.
  const at = '2026-12-01T09:06:00.000Z';
  const { id, name } = definition;
  const kept = { id, name, definition, createdAt: at, updatedAt: at };
  act(() => useAppStore.setState({ workflows: [kept] }));
  expect(field()).toBeNull();
  cleanup();
  // The run of a workflow that was deleted, with the same step and the same AI.
  const report = await reportOf(WELCOME_REPLY, undefined, ai);
  await waitFor(() => expect(report).toHaveTextContent('Welcome to the team!'));
  expect(field()).toBeNull();
});

it.each([
  {
    kind: 'command output with its own result heading',
    stdout:
      'Long research notes about every hotel.\n\n## Result\n**Booked 3 of 4 hotels.**\n\n| Night | Hotel |\n| --- | --- |\n| 1 | Ritz |',
    first: 'Long research notes',
    second: 'Booked 3 of 4 hotels.',
  },
  {
    kind: 'command batch with a successful run but an unconfirmed item',
    stdout:
      '**One of two reviews confirmed.**\n\n| Pull request | Outcome |\n| --- | --- |\n| [PR 9](https://example.org/9) | Submitted |\n| PR 10 | Unconfirmed |\n\nCheck PR 10 manually.\nEvidence: /tmp/report.json',
    first: 'One of two reviews confirmed.',
    second: 'Check PR 10 manually.',
  },
])('preserves $kind', async ({ stdout, first, second }) => {
  const backend = __setMockBackendForTests();
  const run: StoredRun = {
    id: 'result-run',
    workflowId: 'trip-wf',
    status: 'succeeded',
    startedAt: '2026-12-01T09:00:00.000Z',
    finishedAt: '2026-12-01T09:05:00.000Z',
  };
  const results: StoredNodeResult[] = [
    {
      id: 1,
      runId: run.id,
      nodeId: 'start',
      status: 'succeeded',
      stdout: '',
      stderr: '',
      startedAt: run.startedAt,
    },
    {
      id: 2,
      runId: run.id,
      nodeId: 'plan',
      status: 'succeeded',
      stdout,
      stderr: '',
      startedAt: run.startedAt,
    },
    {
      id: 3,
      runId: run.id,
      nodeId: 'end',
      status: 'succeeded',
      stdout: '',
      stderr: '',
      startedAt: run.startedAt,
    },
  ];
  vi.spyOn(backend, 'listRuns').mockResolvedValue([run]);
  vi.spyOn(backend, 'getRunResults').mockResolvedValue(results);
  vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue({
    schemaVersion: 6,
    id: 'trip-wf',
    name: 'Trip',
    nodes: [
      {
        id: 'start',
        type: 'start',
        label: 'Start',
        position: { x: 0, y: 0 },
        config: {},
      },
      {
        id: 'plan',
        type: 'command',
        label: 'Print the plan',
        position: { x: 0, y: 0 },
        config: { executable: 'cat', args: ['plan.md'] },
      },
      { id: 'end', type: 'end', label: 'End', position: { x: 0, y: 0 }, config: {} },
    ],
    edges: [
      { id: 'a', source: 'start', target: 'plan' },
      { id: 'b', source: 'plan', target: 'end' },
    ],
  });
  useAppStore.setState({
    runs: [run],
    activeRunId: run.id,
    runResults: { [run.id]: results },
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  const report = await screen.findByRole('region', { name: 'Run report' });
  await waitFor(() => expect(report).toHaveTextContent(first));
  expect(report).toHaveTextContent(second);
  if (stdout.includes('Unconfirmed')) {
    expect(within(report).getByRole('table')).toHaveTextContent('Unconfirmed');
    expect(within(report).getByRole('link', { name: 'PR 9' })).toHaveAttribute(
      'href',
      'https://example.org/9',
    );
    expect(report).not.toHaveTextContent('/tmp/report.json');
    await userEvent
      .setup()
      .click(within(report).getByRole('button', { name: 'Open full report' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('/tmp/report.json');
  }
});

it('reports the final summary step and numbers every step in its own card', async () => {
  const backend = __setMockBackendForTests();
  const run: StoredRun = {
    id: 'summary-run',
    workflowId: 'ticket-wf',
    status: 'succeeded',
    startedAt: '2026-10-23T19:44:26.000Z',
    finishedAt: '2026-10-23T20:30:54.000Z',
  };
  const row = (
    id: number,
    nodeId: string,
    stdout: string,
    status = 'succeeded',
  ): StoredNodeResult => ({
    id,
    runId: run.id,
    nodeId,
    status,
    stdout,
    stderr: '',
    startedAt: run.startedAt,
  });
  const results: StoredNodeResult[] = [
    row(1, 'start', ''),
    row(2, 'coderabbit', 'No new review has arrived.'),
    row(3, 'fallback', '', 'skipped'),
    row(
      4,
      'summary',
      'Ticket:     DEV-6195\nPR:         https://example.test/pull/3081\n\nAll done.',
    ),
    row(5, 'end', ''),
  ];
  vi.spyOn(backend, 'listRuns').mockResolvedValue([run]);
  vi.spyOn(backend, 'getRunResults').mockResolvedValue(results);
  vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue({
    schemaVersion: 6,
    id: 'ticket-wf',
    name: 'Ticket',
    nodes: [
      {
        id: 'start',
        type: 'start',
        label: 'Start',
        position: { x: 0, y: 0 },
        config: {},
      },
      {
        id: 'coderabbit',
        type: 'agent',
        label: 'Handle CodeRabbit findings',
        position: { x: 0, y: 0 },
        config: {},
      },
      {
        id: 'fallback',
        type: 'command',
        label: 'Fallback',
        position: { x: 0, y: 0 },
        config: {},
      },
      {
        id: 'summary',
        type: 'command',
        label: 'Summary',
        position: { x: 0, y: 0 },
        config: {},
      },
      { id: 'end', type: 'end', label: 'End', position: { x: 0, y: 0 }, config: {} },
    ],
    edges: [
      { id: 'a', source: 'start', target: 'coderabbit' },
      { id: 'b', source: 'coderabbit', target: 'summary' },
      { id: 'f', source: 'coderabbit', target: 'fallback', label: 'failure' },
      { id: 'g', source: 'fallback', target: 'summary' },
      { id: 'c', source: 'summary', target: 'end' },
    ],
  });
  useAppStore.setState({
    runs: [run],
    activeRunId: run.id,
    runResults: { [run.id]: results },
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  const report = await screen.findByRole('region', { name: 'Run report' });
  await waitFor(() => expect(report).toHaveTextContent('from step 3 · Summary'));
  expect(report).not.toHaveTextContent('No new review has arrived.');
  const fields = within(report).getByText('Ticket').closest('dl');
  expect(fields).toHaveTextContent('DEV-6195');
  expect(fields).toHaveTextContent('https://example.test/pull/3081');
  expect(
    within(report).getByRole('link', { name: 'https://example.test/pull/3081' }),
  ).toHaveAttribute('href', 'https://example.test/pull/3081');
  expect(report).toHaveTextContent('All done.');
  // The header counts the same working steps as the progress bar: no Start or
  // End (v0.3.1 said "5 · 1 skipped" above a bar of 3 steps).
  const facts = screen.getByText('Steps').closest('div');
  expect(facts).toHaveTextContent('3 · 1 skipped');
  expect(screen.getByText('2 of 3 steps done · 1 skipped')).toBeInTheDocument();
  // A percentage is only for a run that still goes on.
  expect(screen.queryByText('100%')).toBeNull();
  const bar = screen.getByRole('progressbar', { name: 'Steps finished' });
  expect(bar).toHaveAttribute('aria-valuenow', '3');
  expect(bar).toHaveAttribute('aria-valuemax', '3');
  expect(bar.querySelector('.seg-skipped')).not.toBeNull();
  expect(screen.getByText('Took').closest('div')).toHaveTextContent('46m 28s');
  const steps = within(screen.getByRole('list', { name: 'Steps' })).getAllByRole(
    'listitem',
  );
  expect(steps).toHaveLength(5);
  expect(steps[3]).toHaveClass('run-step', 'step-succeeded');
  expect(within(steps[3]!).getByText('3')).toHaveClass('step-index');
  expect(steps[2]).toHaveClass('step-skipped');
  // The timeline numbers its rows the same way and links to each card.
  const timeline = screen.getByRole('region', { name: 'Run timeline' });
  const link = within(timeline).getByRole('link', { name: /^Step 3:\s*Summary$/ });
  expect(link).toHaveAttribute('href', '#run-result-4');
});

it('names the step a failed run stopped at in its report', async () => {
  const backend = __setMockBackendForTests();
  const run: StoredRun = {
    id: 'failed-run',
    workflowId: 'wf',
    status: 'failed',
    startedAt: '2026-10-23T10:00:00.000Z',
    finishedAt: '2026-10-23T10:01:00.000Z',
  };
  const failed: StoredNodeResult = {
    id: 7,
    runId: run.id,
    nodeId: 'tests',
    status: 'failed',
    stdout: '',
    stderr: '',
    error: 'exit status 2',
    startedAt: run.startedAt,
  };
  vi.spyOn(backend, 'listRuns').mockResolvedValue([run]);
  vi.spyOn(backend, 'getRunResults').mockResolvedValue([failed]);
  vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue({
    schemaVersion: 6,
    id: 'wf',
    name: 'W',
    edges: [],
    nodes: [
      {
        id: 'tests',
        type: 'command',
        label: 'Run tests',
        position: { x: 0, y: 0 },
        config: {},
      },
    ],
  });
  useAppStore.setState({
    runs: [run],
    activeRunId: run.id,
    runResults: { [run.id]: [failed] },
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  const card = await screen.findByRole('region', { name: 'What went wrong' });
  expect(card).toHaveTextContent('Stopped at step 1 · Run tests');
  expect(card).toHaveTextContent('The command ended with a problem.');
  expect(card).toHaveTextContent('exit status 2');
  // There is nothing to report, so no empty report is shown.
  expect(screen.queryByRole('region', { name: 'Run report' })).toBeNull();
});

it('names a rejected approval as the step a run stopped at', async () => {
  const backend = __setMockBackendForTests();
  const run: StoredRun = {
    id: 'rejected-run',
    workflowId: 'wf',
    status: 'failed',
    startedAt: '2026-10-23T10:00:00.000Z',
    finishedAt: '2026-10-23T10:05:00.000Z',
  };
  const rejected: StoredNodeResult = {
    id: 3,
    runId: run.id,
    nodeId: 'approve',
    status: 'rejected',
    stdout: '',
    stderr: '',
    startedAt: run.startedAt,
  };
  vi.spyOn(backend, 'listRuns').mockResolvedValue([run]);
  vi.spyOn(backend, 'getRunResults').mockResolvedValue([rejected]);
  vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue({
    schemaVersion: 6,
    id: 'wf',
    name: 'W',
    edges: [],
    nodes: [
      {
        id: 'approve',
        type: 'approval',
        label: 'Approve the plan',
        position: { x: 0, y: 0 },
        config: {},
      },
    ],
  });
  useAppStore.setState({
    runs: [run],
    activeRunId: run.id,
    runResults: { [run.id]: [rejected] },
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  const card = await screen.findByRole('region', { name: 'What went wrong' });
  expect(card).toHaveTextContent('Stopped at step 1 · Approve the plan');
  expect(card).toHaveTextContent('The approval was declined, so the run stopped here.');
  // Nothing in the workflow is wrong, so no AI is offered to change it.
  expect(within(card).queryByRole('button', { name: 'Suggest a repair' })).toBeNull();
  expect(screen.getByText('Steps').closest('div')).toHaveTextContent('1 · 1 rejected');
  // Rejected is its own outcome on the progress line too, not "1 failed".
  expect(screen.getByText('0 of 1 step done · 1 rejected')).toBeInTheDocument();
});

async function renderRunWith(
  status: RunStatus,
  rows: { nodeId: string; status: string; stdout?: string; stderr?: string }[],
  nodes: Workflow['nodes'],
  extra: Partial<StoredRun> = {},
): Promise<void> {
  const backend = __setMockBackendForTests();
  const run: StoredRun = {
    id: 'counted-run',
    workflowId: 'wf',
    status,
    startedAt: '2026-10-23T10:00:00.000Z',
    finishedAt: '2026-10-23T10:05:00.000Z',
    ...extra,
  };
  const results: StoredNodeResult[] = rows.map((r, index) => ({
    id: index + 1,
    runId: run.id,
    nodeId: r.nodeId,
    status: r.status,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
    startedAt: run.startedAt,
  }));
  vi.spyOn(backend, 'listRuns').mockResolvedValue([run]);
  vi.spyOn(backend, 'getRunResults').mockResolvedValue(results);
  vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue({
    schemaVersion: 6,
    id: 'wf',
    name: 'W',
    edges: [],
    nodes,
  });
  useAppStore.setState({
    runs: [run],
    activeRunId: run.id,
    runResults: { [run.id]: results },
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  await waitFor(() =>
    expect(screen.getByText('Steps').closest('div')).not.toHaveTextContent('…'),
  );
}

function node(
  id: string,
  type: Workflow['nodes'][number]['type'],
): Workflow['nodes'][number] {
  return { id, type, label: id, position: { x: 0, y: 0 }, config: {} };
}

it.each(['', '{"source":"private log"}'])(
  'reports how each step ended for quiet or machine output (%s)',
  async (stdout) => {
    await renderRunWith(
      'succeeded',
      [
        { nodeId: 'start', status: 'succeeded' },
        { nodeId: 'test', status: 'failed' },
        { nodeId: 'test', status: 'succeeded', stdout },
        { nodeId: 'approval', status: 'approved' },
        { nodeId: 'skip', status: 'skipped' },
        { nodeId: 'end', status: 'succeeded' },
      ],
      [
        node('start', 'start'),
        { ...node('test', 'command'), label: 'Build | [check](https://example.org)' },
        node('approval', 'approval'),
        node('skip', 'command'),
        node('end', 'end'),
      ],
    );
    const report = within(await screen.findByRole('region', { name: 'Run report' }));
    const table = report.getByRole('table');
    expect(table).toHaveTextContent('Build | [check](https://example.org)');
    expect(table).toHaveTextContent('approved');
    expect(table).toHaveTextContent('skipped');
    expect(table).not.toHaveTextContent('failed');
    expect(within(table).queryByRole('link')).toBeNull();
    expect(report.queryByText(/private log/)).toBeNull();
    const user = userEvent.setup();
    const saved = vi.spyOn(getBackend(), 'saveTextAs').mockResolvedValue(null);
    await user.click(report.getByRole('button', { name: 'Save as .md…' }));
    expect(saved.mock.calls[0]?.[0]).toBe('W-report.md');
    expect(saved.mock.calls[0]?.[1]).toContain('| `approval` | approved |');
    expect(saved.mock.calls[0]?.[1]).toContain(stdout);
    await user.click(report.getByRole('button', { name: 'Open full report' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('approved');
    expect(dialog.textContent).toContain(stdout);
  },
);

it('keeps the last text a step wrote below the outcomes of a quiet ending', async () => {
  await renderRunWith(
    'succeeded',
    [
      { nodeId: 'write', status: 'succeeded', stdout: 'The brief is ready.' },
      { nodeId: 'send', status: 'succeeded' },
    ],
    [node('start', 'start'), node('write', 'agent'), node('send', 'command')],
  );
  const report = await screen.findByRole('region', { name: 'Run report' });
  expect(within(report).getByRole('table')).toHaveTextContent('send');
  expect(report).toHaveTextContent('Last text output, from step 1 · write');
  expect(report).toHaveTextContent('The brief is ready.');
});

it('marks a dry run wherever its report is shown, saved or shared', async () => {
  await renderRunWith(
    'succeeded',
    [{ nodeId: 'write', status: 'succeeded', stdout: 'Published the release.' }],
    [node('start', 'start'), node('write', 'agent'), node('end', 'end')],
    { execution: { options: { dryRun: true } } },
  );
  const note = 'Dry run. These results are simulated.';
  const report = within(await screen.findByRole('region', { name: 'Run report' }));
  expect(report.getByText(note)).toBeVisible();
  const user = userEvent.setup();
  const saved = vi.spyOn(getBackend(), 'saveTextAs').mockResolvedValue(null);
  await user.click(report.getByRole('button', { name: 'Save as .md…' }));
  expect(saved.mock.calls[0]?.[1]).toBe(`**${note}**\n\nPublished the release.`);
  await user.click(report.getByRole('button', { name: 'Open full report' }));
  expect(await screen.findByRole('dialog')).toHaveTextContent(note);
  await user.click(screen.getByRole('button', { name: 'Close report' }));
  await user.click(report.getByRole('button', { name: 'Share report link' }));
  expect(await screen.findByRole('dialog')).toHaveTextContent(note);
});

it('shows the log of a test runner that writes to stderr', async () => {
  await renderRunWith(
    'failed',
    [{ nodeId: 'test', status: 'failed', stderr: 'Tests: 1 failed, 2 total' }],
    [node('start', 'start'), node('test', 'command'), node('end', 'end')],
  );
  const report = within(await screen.findByRole('region', { name: 'Run report' }));
  expect(report.getByText(/1 failed, 2 total/)).toBeVisible();
  // A link holds what the step printed to stdout, and that is nothing.
  expect(report.queryByRole('button', { name: 'Share report link' })).toBeNull();
  await userEvent.setup().click(report.getByRole('button', { name: 'Open full report' }));
  expect(await screen.findByRole('dialog')).toHaveTextContent('test · stderr');
});

it('calls a step stopped by a cancel cancelled, not failed', async () => {
  await renderRunWith(
    'cancelled',
    [
      { nodeId: 'build', status: 'succeeded' },
      { nodeId: 'tests', status: 'cancelled' },
    ],
    [node('build', 'command'), node('tests', 'command')],
  );
  const facts = screen.getByText('Steps').closest('div');
  expect(facts).toHaveTextContent('2 · 1 cancelled');
  expect(facts).not.toHaveTextContent('failed');
  expect(screen.getByText('1 of 2 steps done · 1 cancelled')).toBeInTheDocument();
});

it('counts recorded steps when the saved workflow cannot be read', async () => {
  const backend = __setMockBackendForTests();
  const run: StoredRun = {
    id: 'unreadable-run',
    workflowId: 'wf',
    status: 'succeeded',
    startedAt: '2026-10-23T10:00:00.000Z',
    finishedAt: '2026-10-23T10:01:00.000Z',
  };
  const results: StoredNodeResult[] = ['start', 'check', 'end'].map((nodeId, index) => ({
    id: index + 1,
    runId: run.id,
    nodeId,
    status: 'succeeded',
    stdout: nodeId === 'check' ? 'true' : '',
    stderr: '',
    startedAt: run.startedAt,
  }));
  vi.spyOn(backend, 'listRuns').mockResolvedValue([run]);
  vi.spyOn(backend, 'getRunResults').mockResolvedValue(results);
  vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  vi.spyOn(backend, 'getRunWorkflow').mockRejectedValue(new Error('bad definition'));
  const definition: Workflow = {
    schemaVersion: 6,
    id: 'wf',
    name: 'W',
    edges: [],
    nodes: [node('start', 'start'), node('check', 'condition'), node('end', 'end')],
  };
  useAppStore.setState({
    runs: [run],
    activeRunId: run.id,
    runResults: { [run.id]: results },
    workflows: [
      {
        id: 'wf',
        name: 'W',
        definition,
        createdAt: run.startedAt,
        updatedAt: run.startedAt,
      },
    ],
    profiles: [],
  });
  render(<RunsView />);
  // Start and End are told apart through today's workflow; the header stops
  // waiting, and a branch decision is never shown as the run's report.
  await waitFor(() =>
    expect(screen.getByText('Steps').closest('div')).toHaveTextContent(/Steps\s*1$/),
  );
  expect(screen.queryByRole('region', { name: 'Run report' })).toBeNull();
});

it('counts no steps for a run of Start and End only', async () => {
  await renderRunWith(
    'succeeded',
    [
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'end', status: 'succeeded' },
    ],
    [node('start', 'start'), node('end', 'end')],
  );
  expect(screen.getByText('Steps').closest('div')).toHaveTextContent(/Steps\s*0$/);
});

it('counts a run its workflow no longer describes by its recorded steps', async () => {
  // A run from before snapshots falls back to today's workflow, which lost a step.
  await renderRunWith(
    'failed',
    [
      { nodeId: 'build', status: 'succeeded' },
      { nodeId: 'removed', status: 'failed' },
    ],
    [node('build', 'command')],
  );
  expect(screen.getByText('Steps').closest('div')).toHaveTextContent('2 · 1 failed');
  expect(screen.queryByRole('progressbar', { name: 'Steps finished' })).toBeNull();
});

it("works out a run's plan cost again when another run that day changes", async () => {
  const backend = __setMockBackendForTests();
  await backend.setSetting(
    'usage.plans',
    '{"claude":{"billing":"subscription","monthlyUsd":124}}',
  );
  const run: StoredRun = {
    id: 'early-run',
    workflowId: 'wf',
    status: 'succeeded',
    startedAt: '2026-10-23T09:00:00.000Z',
    finishedAt: '2026-10-23T09:10:00.000Z',
  };
  const later: StoredRun = {
    id: 'later-run',
    workflowId: 'wf',
    status: 'running',
    startedAt: '2026-10-23T11:00:00.000Z',
  };
  const day = (allDurationMs: number): ReturnType<typeof emptyUsageSummary> => {
    const summary = emptyUsageSummary();
    summary.providerDays = [
      {
        day: '2026-10-23',
        adapter: 'claude',
        agentAttempts: 1,
        durationMs: 600_000,
        reportedUsd: 1,
        reportedUsdAttempts: 1,
        allAgentAttempts: 2,
        allDurationMs,
      },
    ];
    return summary;
  };
  const usage = vi
    .spyOn(backend, 'usageSummary')
    .mockResolvedValueOnce(day(600_000))
    .mockResolvedValue(day(1_200_000));
  vi.spyOn(backend, 'listRuns').mockImplementation(() =>
    Promise.resolve(useAppStore.getState().runs),
  );
  vi.spyOn(backend, 'getRunResults').mockResolvedValue([]);
  vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue({
    schemaVersion: 6,
    id: 'wf',
    name: 'W',
    edges: [],
    nodes: [],
  });
  useAppStore.setState({
    runs: [run, later],
    activeRunId: run.id,
    runResults: { [run.id]: [] },
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  expect(
    (await screen.findByText('Cost on your plans')).closest('div'),
  ).toHaveTextContent('≈ USD 4.00');
  // The later run finishing that day halves this run's part of the fee.
  act(() => useAppStore.setState({ runs: [run, { ...later, status: 'succeeded' }] }));
  // The previous figure stays while the new one loads; no "Set your plans" flash.
  expect(screen.getByText('Cost on your plans')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Set your plans' })).toBeNull();
  await waitFor(() =>
    expect(screen.getByText('Cost on your plans').closest('div')).toHaveTextContent(
      '≈ USD 2.00',
    ),
  );
  expect(usage.mock.calls.length).toBeGreaterThanOrEqual(2);
});

it('shows a finished run at its plan cost beside the API value', async () => {
  const backend = __setMockBackendForTests();
  await backend.setSetting(
    'usage.plans',
    '{"claude":{"billing":"subscription","monthlyUsd":124}}',
  );
  const run: StoredRun = {
    id: 'planned-run',
    workflowId: 'wf',
    status: 'succeeded',
    startedAt: '2026-10-23T10:00:00.000Z',
    finishedAt: '2026-10-23T10:10:00.000Z',
  };
  const agent: StoredNodeResult = {
    id: 1,
    runId: run.id,
    nodeId: 'agent',
    status: 'succeeded',
    stdout: 'done',
    stderr: '',
    startedAt: run.startedAt,
    durationMs: 600_000,
    structuredJson: JSON.stringify({
      agentUsage: { adapter: 'claude', model: 'm', reported_cost_usd: 55.7567 },
    }),
  };
  const summary = emptyUsageSummary();
  summary.providerDays = [
    {
      day: '2026-10-23',
      adapter: 'claude',
      agentAttempts: 1,
      durationMs: 600_000,
      reportedUsd: 55.7567,
      reportedUsdAttempts: 1,
      allAgentAttempts: 2,
      allDurationMs: 1_200_000,
    },
  ];
  const usage = vi.spyOn(backend, 'usageSummary').mockResolvedValue(summary);
  vi.spyOn(backend, 'listRuns').mockResolvedValue([run]);
  vi.spyOn(backend, 'getRunResults').mockResolvedValue([agent]);
  vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue({
    schemaVersion: 6,
    id: 'wf',
    name: 'W',
    edges: [],
    nodes: [{ id: 'agent', type: 'agent', position: { x: 0, y: 0 }, config: {} }],
  });
  useAppStore.setState({
    runs: [run],
    activeRunId: run.id,
    runResults: { [run.id]: [agent] },
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  // Half of the day's agent time on a USD 124/month (31-day) plan.
  expect(
    (await screen.findByText('Cost on your plans')).closest('div'),
  ).toHaveTextContent('≈ USD 2.00');
  expect(usage).toHaveBeenCalledWith({
    from: '2026-10-23T00:00:00.000Z',
    to: '2026-10-24T00:00:00.000Z',
    runIds: ['planned-run'],
  });
  const value = screen.getByText('API value', { selector: 'dt' }).closest('div');
  expect(value).toHaveTextContent('USD 55.76');
  expect(value).not.toHaveTextContent('Set your plans');
});

it('waits for the run workflow before choosing the report', async () => {
  const backend = __setMockBackendForTests();
  const run: StoredRun = {
    id: 'gated-run',
    workflowId: 'wf',
    status: 'succeeded',
    startedAt: '2026-10-23T10:00:00.000Z',
    finishedAt: '2026-10-23T10:01:00.000Z',
  };
  const rows: StoredNodeResult[] = [
    {
      id: 1,
      runId: run.id,
      nodeId: 'review',
      status: 'succeeded',
      stdout: 'No blocking findings.',
      stderr: '',
      startedAt: run.startedAt,
    },
    {
      id: 2,
      runId: run.id,
      nodeId: 'gate',
      status: 'succeeded',
      stdout: 'false',
      stderr: '',
      startedAt: run.startedAt,
    },
  ];
  let release: (workflow: Workflow) => void = () => {};
  vi.spyOn(backend, 'getRunWorkflow').mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  vi.spyOn(backend, 'listRuns').mockResolvedValue([run]);
  vi.spyOn(backend, 'getRunResults').mockResolvedValue(rows);
  vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  useAppStore.setState({
    runs: [run],
    activeRunId: run.id,
    runResults: { [run.id]: rows },
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  await screen.findByText('Loading run details…');
  expect(screen.queryByRole('list', { name: 'Steps' })).toBeNull();
  expect(screen.getByRole('region', { name: 'Run history' })).toBeVisible();
  // Until the workflow arrives, "false" could be mistaken for the report.
  expect(screen.queryByRole('region', { name: 'Run report' })).toBeNull();
  await act(async () => {
    release({
      schemaVersion: 6,
      id: 'wf',
      name: 'W',
      nodes: [
        {
          id: 'review',
          type: 'agent',
          label: 'Review',
          position: { x: 0, y: 0 },
          config: {},
        },
        {
          id: 'gate',
          type: 'condition',
          label: 'Gate',
          position: { x: 0, y: 0 },
          config: {},
        },
        { id: 'end', type: 'end', label: 'End', position: { x: 0, y: 0 }, config: {} },
      ],
      edges: [
        { id: 'a', source: 'review', target: 'gate' },
        { id: 'b', source: 'gate', target: 'end', label: 'false' },
      ],
    });
    await Promise.resolve();
  });
  const report = await screen.findByRole('region', { name: 'Run report' });
  expect(report).toHaveTextContent('from step 1 · Review');
  expect(report).toHaveTextContent('No blocking findings.');
});

it('reads a paused run as still going and its approval prompt as a prompt', async () => {
  const backend = __setMockBackendForTests();
  // The core stamps finishedAt when a run pauses; it has not finished.
  const paused: StoredRun = {
    ...liveRun('paused', 'paused'),
    finishedAt: '2026-10-08T10:05:00Z',
  };
  const done: StoredRun = {
    ...liveRun('done', 'succeeded'),
    finishedAt: '2026-10-08T10:05:00Z',
  };
  const prompt = (runId: string, id: number): StoredNodeResult => ({
    ...resultRow(runId, id, 'paused'),
    nodeId: 'gate',
    stdout: '',
    error: 'Check the plan before tests run.',
  });
  const rows: Record<string, StoredNodeResult[]> = {
    paused: [prompt('paused', 1)],
    done: [prompt('done', 1), { ...resultRow('done', 2, 'approved'), nodeId: 'gate' }],
  };
  vi.spyOn(backend, 'listRuns').mockResolvedValue([paused, done]);
  vi.spyOn(backend, 'getRunResults').mockImplementation((id) =>
    Promise.resolve(rows[id] ?? []),
  );
  vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue(null);
  useAppStore.setState({
    runs: [paused, done],
    activeRunId: 'paused',
    runResults: rows,
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  const rowsInList = [
    ...within(screen.getByRole('region', { name: 'Run history' })).getAllByRole('button'),
  ].filter((button) => button.classList.contains('run-row'));
  expect(rowsInList[0]).toHaveTextContent('so far');
  expect(rowsInList[0]).not.toHaveTextContent('took');
  expect(rowsInList[1]).toHaveTextContent('took 5m');
  // The question is next to the buttons and in its step.
  const [question, ...message] = await screen.findAllByText(
    'Check the plan before tests run.',
  );
  // Between the question and its answer is only what a yes does.
  expect(question?.nextElementSibling).toHaveTextContent(/^After your yes:/);
  expect(document.getElementById('run-actions')).toContainElement(question!);
  expect(message).toHaveLength(1);
  expect(message[0]?.closest('[role="alert"]')).toBeNull();
  expect(screen.getByRole('button', { name: /All runs/ })).toBeInTheDocument();
  // Once decided, the waiting row reads as history next to the decision.
  await userEvent.setup().click(rowsInList[1]!);
  const steps = await screen.findByRole('list', { name: 'Steps' });
  expect(document.querySelector('.approval-question')).toBeNull();
  const stepCards = (): HTMLElement[] =>
    within(steps)
      .getAllByRole('listitem')
      .filter((item) => item.classList.contains('run-step'));
  await waitFor(() => expect(stepCards()).toHaveLength(2));
  const [asked, decision] = stepCards();
  expect(asked).toHaveClass('step-waited');
  expect(within(asked!).getByText('Waited')).toBeInTheDocument();
  expect(decision).toHaveTextContent('Approved');
});

it('keeps an approval note with the run it was typed for', async () => {
  const backend = __setMockBackendForTests();
  const runs = [liveRun('a', 'paused'), liveRun('b', 'paused')];
  const rows: Record<string, StoredNodeResult[]> = {
    a: [{ ...resultRow('a', 1, 'paused'), nodeId: 'gate' }],
    b: [{ ...resultRow('b', 1, 'paused'), nodeId: 'gate' }],
  };
  vi.spyOn(backend, 'listRuns').mockResolvedValue(runs);
  vi.spyOn(backend, 'getRunResults').mockImplementation((id) =>
    Promise.resolve(rows[id] ?? []),
  );
  vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue(null);
  useAppStore.setState({
    runs,
    activeRunId: 'a',
    runResults: rows,
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText(/^Note/), 'LGTM');
  act(() => {
    useAppStore.setState({ activeRunId: 'b' });
  });
  expect(await screen.findByLabelText(/^Note/)).toHaveValue('');
  act(() => {
    useAppStore.setState({ activeRunId: 'a' });
  });
  expect(await screen.findByLabelText(/^Note/)).toHaveValue('LGTM');
});

it('shows a run started in the background while nothing else runs', async () => {
  vi.useFakeTimers();
  const backend = __setMockBackendForTests();
  let runs = [liveRun('old', 'succeeded')];
  vi.spyOn(backend, 'listRuns').mockImplementation(() => Promise.resolve(runs));
  vi.spyOn(backend, 'getRunResults').mockResolvedValue([]);
  vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue(null);
  useAppStore.setState({
    runs,
    activeRunId: null,
    runResults: {},
    runResultStatus: {},
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  await advance(0);
  // A schedule starts a run while the page is open and idle.
  runs = [liveRun('scheduled', 'running'), ...runs];
  await advance(10_000);
  expect(screen.getAllByRole('img', { name: 'Live run' })).toHaveLength(1);
});

it('titles a run of a deleted workflow with the name saved in the run', async () => {
  const backend = __setMockBackendForTests();
  const run = {
    ...liveRun('orphan', 'succeeded'),
    workflowId: 'wf-gone',
    execution: { options: {}, file: { name: 'Nightly checks', path: '/r/nightly.json' } },
  };
  const other = { ...liveRun('orphan-2', 'failed'), workflowId: 'wf-gone' };
  vi.spyOn(backend, 'listRuns').mockResolvedValue([run, other]);
  vi.spyOn(backend, 'getRunResults').mockResolvedValue([]);
  vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue({
    schemaVersion: 6,
    id: 'wf-gone',
    name: 'Nightly checks',
    nodes: [],
    edges: [],
  });
  useAppStore.setState({
    runs: [run, other],
    activeRunId: run.id,
    runResults: { [run.id]: [] },
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  expect(
    await screen.findByRole('heading', { name: 'Nightly checks' }),
  ).toBeInTheDocument();
  // The list names every run of it, not only the selected one.
  await waitFor(() => expect(screen.queryByText('wf-gone')).toBeNull());
  // The header and both list rows.
  expect(screen.getAllByText('Nightly checks')).toHaveLength(3);
  expect(screen.getByText('/r/nightly.json')).toBeVisible();
});

async function renderRun(
  run: StoredRun,
  results: StoredNodeResult[],
  workflow: Workflow,
  setup?: (backend: Backend) => void,
): Promise<void> {
  const backend = __setMockBackendForTests();
  setup?.(backend);
  vi.spyOn(backend, 'listRuns').mockImplementation(() =>
    Promise.resolve(useAppStore.getState().runs),
  );
  vi.spyOn(backend, 'getRunResults').mockImplementation((id) =>
    Promise.resolve(useAppStore.getState().runResults[id] ?? []),
  );
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue(workflow);
  vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  useAppStore.setState({
    runs: [run],
    activeRunId: run.id,
    runResults: { [run.id]: results },
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  await screen.findAllByText(results[0]?.nodeId === 'impl' ? 'Implement' : 'Tests', {
    selector: '.run-step-title',
  });
}

const readableWorkflow: Workflow = {
  schemaVersion: 6,
  id: 'readable-wf',
  name: 'Readable',
  defaults: { repoDir: '/work/repo' },
  edges: [],
  nodes: [
    {
      id: 'impl',
      type: 'agent',
      label: 'Implement',
      position: { x: 0, y: 0 },
      config: { prompt: 'Fix the login bug.\nKeep it small.' },
    },
    {
      id: 'tests',
      type: 'command',
      label: 'Tests',
      position: { x: 0, y: 0 },
      config: { executable: 'pnpm', args: ['test'] },
    },
  ],
};

function readableRow(overrides: Partial<StoredNodeResult>): StoredNodeResult {
  return {
    id: 1,
    runId: 'readable',
    nodeId: 'impl',
    status: 'succeeded',
    stdout: '',
    stderr: '',
    startedAt: '2026-11-11T10:00:00Z',
    ...overrides,
  };
}

it('leads each step with what it did and keeps logs under Details', async () => {
  await renderRun(
    {
      id: 'readable',
      workflowId: 'readable-wf',
      status: 'succeeded',
      startedAt: '2026-11-11T10:00:00Z',
    },
    [
      readableRow({
        stdout: 'Fixed the session check.',
        stderr: 'deprecation warning',
        structuredJson: JSON.stringify({
          agentActivity: 'Tool: Edit\nTool: Bash',
          agentDigest: {
            files: [{ path: '/work/repo/src/login.ts', change: 'edited' }],
            commands: [
              { command: 'cargo test', status: 'succeeded', exitCode: 0, test: true },
            ],
          },
        }),
      }),
      readableRow({
        id: 2,
        nodeId: 'tests',
        exitCode: 0,
        stdout: ' Tests  12 passed (12)\n' + 'line\n'.repeat(10),
        structuredJson: '{"command":"pnpm test"}',
      }),
    ],
    readableWorkflow,
  );
  const [impl, tests] = screen
    .getAllByRole('listitem')
    .filter((item) => item.classList.contains('run-step'));
  if (impl === undefined || tests === undefined) throw new Error('two steps expected');
  expect(within(impl).getByText('Fix the login bug.')).toBeInTheDocument();
  expect(within(impl).getByText('Changed 1 file (1 edited)')).toBeInTheDocument();
  expect(within(impl).getByText('Tests passed: cargo test')).toBeInTheDocument();
  // The agent's answer stays in view; its activity and stderr are in Details.
  expect(within(impl).getByRole('region', { name: 'Result, step 1' })).toHaveTextContent(
    'Fixed the session check.',
  );
  const details = within(impl).getByText('Details and log').closest('details');
  expect(details).not.toHaveAttribute('open');
  expect(details).toHaveTextContent('deprecation warning');
  expect(within(tests).getByText('Tests passed: 12 passed')).toBeInTheDocument();
  expect(within(tests).getByText('Details and log').closest('details')).toHaveTextContent(
    'pnpm test',
  );
  expect(screen.getByText('Steps').closest('div')).toHaveTextContent('2');
});

it('shows what running steps do now, including parallel ones', async () => {
  await renderRun(
    {
      id: 'readable',
      workflowId: 'readable-wf',
      status: 'running',
      startedAt: '2026-11-11T10:00:00Z',
    },
    [
      readableRow({
        status: 'running',
        structuredJson: JSON.stringify({
          agentDigest: {
            doing: 'Editing src/login.ts',
            message: 'Checking the cookie path.',
          },
        }),
      }),
      readableRow({ id: 2, nodeId: 'tests', status: 'running' }),
    ],
    readableWorkflow,
  );
  expect(
    screen.getByText('Running now in parallel: Implement, Tests'),
  ).toBeInTheDocument();
  expect(screen.getByText('Editing src/login.ts')).toBeInTheDocument();
  expect(screen.getByText('Checking the cookie path.')).toBeInTheDocument();
  expect(screen.getByText('Running…')).toBeInTheDocument();
});

it('opens Details for a failed step and labels loop visits and corrections', async () => {
  await renderRun(
    {
      id: 'readable',
      workflowId: 'readable-wf',
      status: 'failed',
      startedAt: '2026-11-11T10:00:00Z',
    },
    [
      readableRow({ nodeId: 'tests', exitCode: 0, stdout: 'ok' }),
      readableRow({
        id: 2,
        nodeId: 'tests',
        status: 'failed',
        exitCode: 1,
        stdout: 'x\n'.repeat(20),
        stderr: 'boom',
      }),
      readableRow({
        id: 3,
        structuredJson: '{"correction":{"feedbackIds":[7],"round":1}}',
        stdout: 'Kept the old config keys.',
      }),
    ],
    readableWorkflow,
  );
  const cards = screen
    .getAllByRole('listitem')
    .filter((item) => item.classList.contains('run-step'));
  const failed = cards[1];
  if (failed === undefined) throw new Error('failed step expected');
  expect(within(failed).getByText('Visit 2')).toBeInTheDocument();
  expect(within(failed).getByText('Tests failed (exit 1)')).toBeInTheDocument();
  expect(within(failed).getByText('Details and log').closest('details')).toHaveAttribute(
    'open',
  );
  expect(screen.getByText('Correction for feedback #7')).toBeInTheDocument();
});

it('sends feedback on a step of a live run and lists what became of it', async () => {
  const backend = __setMockBackendForTests();
  const items: import('../lib/feedback').RunFeedback[] = [];
  const submit = vi
    .spyOn(backend, 'submitStepFeedback')
    .mockImplementation((runId, nodeId, text, resultId) => {
      const item = {
        id: 7,
        runId,
        nodeId,
        ...(resultId === undefined ? {} : { resultId }),
        text,
        status: 'pending' as const,
        decision: '',
        correctionResultIds: [],
        acknowledged: false,
        createdAt: '',
        updatedAt: '',
      };
      items.push(item);
      return Promise.resolve(item);
    });
  vi.spyOn(backend, 'listRunFeedback').mockImplementation(() =>
    Promise.resolve([...items]),
  );
  vi.spyOn(backend, 'listRuns').mockImplementation(() =>
    Promise.resolve(useAppStore.getState().runs),
  );
  vi.spyOn(backend, 'getRunResults').mockImplementation((id) =>
    Promise.resolve(useAppStore.getState().runResults[id] ?? []),
  );
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue({
    ...readableWorkflow,
    nodes: [
      ...readableWorkflow.nodes,
      {
        id: 'push',
        type: 'command',
        label: 'Push branch',
        position: { x: 0, y: 0 },
        config: { executable: 'git', args: ['push'], publishes: true },
      },
    ],
  });
  vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  useAppStore.setState({
    runs: [
      {
        id: 'readable',
        workflowId: 'readable-wf',
        status: 'running',
        startedAt: '2026-11-11T10:00:00Z',
      },
    ],
    activeRunId: 'readable',
    runResults: {
      readable: [
        readableRow({ stdout: 'v1' }),
        readableRow({ id: 2, nodeId: 'tests', status: 'running' }),
      ],
    },
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  const button = await screen.findByRole('button', {
    name: 'Send feedback on Implement, step 1',
  });
  fireEvent.click(button);
  const box = screen.getByLabelText(/Feedback on Implement/);
  expect(
    screen.getByText(/It is checked before "Push branch" publishes/),
  ).toBeInTheDocument();
  fireEvent.change(box, {
    target: { value: 'Keep compatibility with the old configuration.' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }));
  await waitFor(() =>
    expect(submit).toHaveBeenCalledWith(
      'readable',
      'impl',
      'Keep compatibility with the old configuration.',
      1,
    ),
  );
  const list = await screen.findByRole('list', { name: 'Feedback on this step' });
  expect(within(list).getByText('Waiting')).toBeInTheDocument();
  expect(
    within(list).getByText('Keep compatibility with the old configuration.'),
  ).toBeInTheDocument();
  expect(screen.getByText(/1 waiting/)).toBeInTheDocument();
});

it('keeps feedback in view when the step goes on or the run ends before it is sent', async () => {
  const run: StoredRun = {
    id: 'readable',
    workflowId: 'readable-wf',
    status: 'running',
    startedAt: '2026-11-11T10:00:00Z',
  };
  const show = (next: StoredRun, rows: StoredNodeResult[]): void =>
    act(() => useAppStore.setState({ runs: [next], runResults: { readable: rows } }));
  await renderRun(run, [readableRow({ stdout: 'v1' })], readableWorkflow);
  fireEvent.click(
    await screen.findByRole('button', { name: 'Send feedback on Implement, step 1' }),
  );
  const box = (): HTMLElement => screen.getByLabelText(/Feedback on Implement/);
  fireEvent.change(box(), { target: { value: 'Keep the old names.' } });

  // The step works again, so its first result takes no feedback any more.
  const again = [
    readableRow({ stdout: 'v1' }),
    readableRow({ id: 2, stdout: 'v2', status: 'running' }),
  ];
  show(run, again);
  expect(box()).toHaveValue('Keep the old names.');
  expect(screen.getByText(/not sent, because the step went on/)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Send feedback' })).toBeNull();

  // Its newest result opens with the same words.
  fireEvent.click(screen.getByRole('button', { name: /^Send feedback on Implement/ }));
  expect(box()).toHaveValue('Keep the old names.');
  expect(screen.getByRole('button', { name: 'Send feedback' })).toBeEnabled();

  show({ ...run, status: 'succeeded', finishedAt: '2026-11-11T10:05:00Z' }, again);
  expect(box()).toHaveValue('Keep the old names.');
  expect(screen.getByText(/not sent, because the run ended first/)).toBeVisible();
  fireEvent.click(
    within(box().closest('.feedback-composer') as HTMLElement).getByRole('button', {
      name: 'Close',
    }),
  );
  expect(screen.queryByLabelText(/Feedback on Implement/)).toBeNull();
});

it('sends the words that are shown, and keeps those of a run that ended meanwhile', async () => {
  const run: StoredRun = {
    id: 'readable',
    workflowId: 'readable-wf',
    status: 'running',
    startedAt: '2026-11-11T10:00:00Z',
  };
  const rows = [readableRow({ stdout: 'v1' })];
  let answer = (): void => undefined;
  await renderRun(run, rows, readableWorkflow);
  const submit = vi.spyOn(getBackend(), 'submitStepFeedback').mockImplementation(
    () =>
      new Promise((_, reject) => {
        answer = () => reject(new Error('The computer does not answer.'));
      }),
  );
  fireEvent.click(
    await screen.findByRole('button', { name: 'Send feedback on Implement, step 1' }),
  );
  const box = (): HTMLElement => screen.getByLabelText(/Feedback on Implement/);
  fireEvent.change(box(), { target: { value: 'Keep the old names.' } });
  expect(box()).not.toHaveAttribute('readonly');
  fireEvent.click(screen.getByRole('button', { name: 'Send feedback' }));
  expect(box()).toHaveAttribute('readonly');
  expect(submit).toHaveBeenCalledOnce();
  act(answer);
  expect(await screen.findByText('The computer does not answer.')).toBeVisible();
  expect(box()).not.toHaveAttribute('readonly');

  // Somebody leaves the page, and the run ends.
  cleanup();
  await renderRun(
    { ...run, status: 'succeeded', finishedAt: '2026-11-11T10:05:00Z' },
    rows,
    readableWorkflow,
  );
  await waitFor(() => expect(box()).toHaveValue('Keep the old names.'));
  expect(box()).not.toHaveFocus();
  fireEvent.click(
    within(box().closest('.feedback-composer') as HTMLElement).getByRole('button', {
      name: 'Close',
    }),
  );
  expect(screen.queryByLabelText(/Feedback on Implement/)).toBeNull();
});

it('offers no feedback on finished runs and links checks and corrections', async () => {
  const feedbackItems: import('../lib/feedback').RunFeedback[] = [
    {
      id: 3,
      runId: 'readable',
      nodeId: 'impl',
      resultId: 1,
      text: 'Keep old keys.',
      status: 'addressed',
      decision: 'Corrected by "Implement"; the steps that use its work ran again.',
      targetNodeId: 'impl',
      checkResultId: 2,
      correctionResultIds: [3],
      round: 1,
      acknowledged: false,
      createdAt: '',
      updatedAt: '',
    },
  ];
  await renderRun(
    {
      id: 'readable',
      workflowId: 'readable-wf',
      status: 'succeeded',
      startedAt: '2026-11-11T10:00:00Z',
    },
    [
      readableRow({ stdout: 'v1' }),
      readableRow({ id: 2, status: 'checked', stdout: 'Checked.' }),
      readableRow({
        id: 3,
        stdout: 'v2',
        structuredJson: '{"correction":{"feedbackIds":[3],"round":1}}',
      }),
    ],
    readableWorkflow,
    (backend) => {
      vi.spyOn(backend, 'listRunFeedback').mockResolvedValue(feedbackItems);
    },
  );
  expect(screen.queryByRole('button', { name: /Send feedback/ })).toBeNull();
  const list = await screen.findByRole('list', { name: 'Feedback on this step' });
  expect(within(list).getByText('Addressed')).toBeInTheDocument();
  expect(within(list).getByRole('link', { name: 'Check (step 1)' })).toHaveAttribute(
    'href',
    '#run-result-2',
  );
  expect(within(list).getByRole('link', { name: 'Correction (step 1)' })).toHaveAttribute(
    'href',
    '#run-result-3',
  );
});

it('shows a feedback pause apart from approvals and continues it', async () => {
  let resume: ReturnType<typeof vi.fn> | undefined;
  const pauseItems: import('../lib/feedback').RunFeedback[] = [
    {
      id: 4,
      runId: 'readable',
      nodeId: 'impl',
      text: 'Use the strict lint profile.',
      status: 'needs-attention',
      decision: 'No AI step before this step can act on feedback.',
      correctionResultIds: [],
      acknowledged: false,
      createdAt: '',
      updatedAt: '',
    },
  ];
  await renderRun(
    {
      id: 'readable',
      workflowId: 'readable-wf',
      status: 'paused',
      startedAt: '2026-11-11T10:00:00Z',
      execution: {
        options: {},
        feedback: {
          pause: { id: 9, reason: '1 feedback message needs your attention.' },
        },
      },
    },
    [readableRow({ stdout: 'v1' })],
    readableWorkflow,
    (backend) => {
      vi.spyOn(backend, 'listRunFeedback').mockResolvedValue(pauseItems);
      resume = vi.fn().mockResolvedValue(undefined);
      backend.continueFeedbackRun = resume as Backend['continueFeedbackRun'];
    },
  );
  expect(screen.queryByRole('button', { name: 'Approve & continue' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Decide about the corrections' }));
  const dialog = await screen.findByRole('dialog', {
    name: 'Feedback needs your attention',
  });
  expect(within(dialog).getByText('Use the strict lint profile.')).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Continue as it is' }));
  await waitFor(() => expect(resume).toHaveBeenCalledWith('readable', 9));
});

it('keeps feedback on a step whose latest row is a feedback check', async () => {
  await renderRun(
    {
      id: 'readable',
      workflowId: 'readable-wf',
      status: 'paused',
      startedAt: '2026-11-11T10:00:00Z',
      execution: { options: {} },
    },
    [
      readableRow({ stdout: 'v1' }),
      readableRow({ id: 2, status: 'checked', stdout: 'not sure' }),
    ],
    readableWorkflow,
  );
  expect(
    await screen.findByRole('button', { name: 'Send feedback on Implement, step 1' }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: /Send feedback on Implement, step 2/ }),
  ).toBeNull();
});

it('invites a pick when no run is open and opens the latest one', async () => {
  const backend = __setMockBackendForTests();
  vi.spyOn(backend, 'listRuns').mockImplementation(() =>
    Promise.resolve(useAppStore.getState().runs),
  );
  const startedAt = new Date().toISOString();
  useAppStore.setState({
    runs: [
      { id: 'newest', workflowId: 'wf', status: 'succeeded', startedAt },
      { id: 'older', workflowId: 'wf', status: 'failed', startedAt },
    ],
    activeRunId: null,
    runResults: { newest: [], older: [] },
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  const details = screen.getByRole('region', { name: 'Run details' });
  expect(
    within(details).getByRole('heading', { name: 'Pick a run' }),
  ).toBeInTheDocument();
  await userEvent
    .setup()
    .click(within(details).getByRole('button', { name: 'Open the latest run' }));
  await waitFor(() => {
    expect(useAppStore.getState().activeRunId).toBe('newest');
  });
});

it('finds older runs, opens them and falls back to the recent ones', async () => {
  const backend = __setMockBackendForTests();
  const run = (id: string, workflowId: string, minutes: number): StoredRun => ({
    id,
    workflowId,
    status: 'succeeded',
    startedAt: new Date(Date.now() - minutes * 60_000).toISOString(),
    inputs: { ticket: id === 'older' ? 'ABC-9' : 'none' },
  });
  const all = [
    ...Array.from({ length: 150 }, (_, i) => run(`run-${String(i)}`, 'wf-a', i)),
    run('older', 'wf-b', 5000),
  ];
  const workflows = [
    { ...createEmptyWorkflow('Daily digest'), id: 'wf-a' },
    { ...createEmptyWorkflow('Ticket plan'), id: 'wf-b' },
  ].map((w) => ({
    id: w.id,
    name: w.name,
    definition: w,
    createdAt: '',
    updatedAt: '',
  }));
  vi.spyOn(backend, 'listRuns').mockImplementation((limit = 50) =>
    Promise.resolve(all.slice(0, limit)),
  );
  vi.spyOn(backend, 'getRun').mockImplementation((id) =>
    Promise.resolve(all.find((r) => r.id === id) ?? null),
  );
  vi.spyOn(backend, 'getRunResults').mockResolvedValue([]);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue(null);
  const search = vi
    .spyOn(backend, 'searchRuns')
    .mockImplementation((filter) =>
      Promise.resolve(
        all
          .filter((r) =>
            runMatches(r, filter, [workflows.find((w) => w.id === r.workflowId)?.name]),
          )
          .slice(0, filter.limit),
      ),
    );
  useAppStore.setState({
    runs: all.slice(0, 100),
    activeRunId: null,
    runResults: {},
    workflows,
    profiles: [],
  });
  render(<RunsView />);
  const user = userEvent.setup();
  const history = screen.getByRole('region', { name: 'Run history' });
  const titles = (): number => history.querySelectorAll('.run-row').length;
  expect(titles()).toBe(100);
  expect(search).not.toHaveBeenCalled();

  await user.click(screen.getByRole('button', { name: 'Show older runs' }));
  await waitFor(() => {
    expect(titles()).toBe(151);
  });
  expect(screen.queryByRole('button', { name: 'Show older runs' })).toBeNull();

  const box = screen.getByRole('searchbox', { name: 'Search runs' });
  await user.type(box, 'abc-9 ticket');
  await waitFor(() => {
    expect(titles()).toBe(1);
  });
  await user.click(within(history).getByRole('button', { name: /^Ticket plan/ }));
  await waitFor(() => {
    expect(useAppStore.getState().activeRunId).toBe('older');
  });
  expect(box).toHaveValue('abc-9 ticket');

  await user.clear(box);
  await user.type(box, 'nothing like this');
  expect(await screen.findByText('No runs match.')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Clear filters' }));
  expect(box).toHaveValue('');

  // An older app on the paired computer does not know the search.
  search.mockRejectedValue(new Error('Unknown operation.'));
  await user.selectOptions(screen.getByRole('combobox', { name: 'Workflow' }), 'wf-b');
  expect(await screen.findByText(/Only recent runs were searched/)).toBeInTheDocument();
  expect(titles()).toBe(1);
}, 20_000);

it('keeps a newer failed search result until the recent list catches up', async () => {
  const backend = __setMockBackendForTests();
  const running: StoredRun = {
    id: 'recent-running',
    workflowId: 'wf',
    startedAt: new Date().toISOString(),
    status: 'running',
  };
  vi.spyOn(backend, 'listRuns').mockResolvedValue([running]);
  vi.spyOn(backend, 'searchRuns').mockResolvedValue([{ ...running, status: 'failed' }]);
  useAppStore.setState({
    runs: [running],
    activeRunId: null,
    workflows: [],
    profiles: [],
    runResults: {},
  });
  render(<RunsView />);
  await userEvent
    .setup()
    .selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'failed');
  const history = screen.getByRole('region', { name: 'Run history' });
  await waitFor(() => expect(history).toHaveTextContent('Failed'));
  expect(history).not.toHaveTextContent('Running');
});

it('drops a waiting run from an active search while a failed refresh is pending', async () => {
  const backend = __setMockBackendForTests();
  const waiting: StoredRun = {
    id: 'waiting',
    workflowId: 'wf',
    startedAt: new Date().toISOString(),
    status: 'paused',
  };
  const done: StoredRun = { ...waiting, status: 'succeeded' };
  vi.spyOn(backend, 'listRuns').mockResolvedValue([waiting]);
  const search = vi
    .spyOn(backend, 'searchRuns')
    .mockResolvedValueOnce([waiting])
    .mockRejectedValue(new Error('Offline'));
  useAppStore.setState({
    runs: [waiting],
    activeRunId: null,
    workflows: [],
    profiles: [],
    runResults: {},
  });
  render(<RunsView />);
  const user = userEvent.setup();
  await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'active');
  await waitFor(() => expect(search).toHaveBeenCalledTimes(1));
  const history = screen.getByRole('region', { name: 'Run history' });
  expect(history).toHaveTextContent('Waiting');
  expect(screen.getByRole('button', { name: 'Clear filters' })).toBeInTheDocument();
  act(() => useAppStore.setState({ runs: [done] }));
  expect(history).not.toHaveTextContent('Succeeded');
  await waitFor(() => expect(history).toHaveTextContent(/has not answered/));
  expect(history).not.toHaveTextContent('Succeeded');
});

it('keeps opening an older run while updates arrive', async () => {
  const backend = __setMockBackendForTests();
  const run = (id: string, status: StoredRun['status']): StoredRun => ({
    id,
    workflowId: 'wf',
    status,
    startedAt: new Date().toISOString(),
  });
  const waiting = run('waiting', 'paused');
  vi.spyOn(backend, 'listRuns').mockResolvedValue([waiting]);
  const search = vi
    .spyOn(backend, 'searchRuns')
    .mockResolvedValue([run('older', 'failed')]);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue(null);
  const results = vi.spyOn(backend, 'getRunResults').mockResolvedValue([]);
  let answer: (run: StoredRun) => void = () => {};
  vi.spyOn(backend, 'getRun').mockImplementation(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  useAppStore.setState({
    runs: [waiting],
    activeRunId: 'waiting',
    runResults: {},
    workflows: [],
    profiles: [],
  });
  render(<RunsView />);
  const user = userEvent.setup();
  await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'failed');
  const history = screen.getByRole('region', { name: 'Run history' });
  await user.click(await within(history).findByRole('button', { name: /Failed/ }));
  results.mockClear();
  // The next update comes before the older run has loaded.
  await user.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(search).toHaveBeenCalledTimes(2));
  expect(results).not.toHaveBeenCalled();
  answer(run('older', 'failed'));
  await waitFor(() => expect(useAppStore.getState().activeRunId).toBe('older'));
});

it('updates unfinished runs outside the recent list and names a deleted workflow', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const backend = __setMockBackendForTests();
    const older: StoredRun = {
      id: 'older',
      workflowId: 'wf-a',
      status: 'paused',
      startedAt: new Date(0).toISOString(),
    };
    const recent: StoredRun = {
      ...older,
      id: 'recent',
      workflowId: 'wf-b',
      status: 'cancelled',
    };
    vi.spyOn(backend, 'listRuns').mockResolvedValue([recent]);
    const search = vi.spyOn(backend, 'searchRuns').mockResolvedValue([older]);
    const workflow = (id: string, name: string): StoredWorkflow => ({
      id,
      name,
      definition: { ...createEmptyWorkflow(name), id },
      createdAt: '',
      updatedAt: '',
    });
    const [a, b] = [workflow('wf-a', 'Daily digest'), workflow('wf-b', 'Ticket plan')];
    useAppStore.setState({
      runs: [recent],
      activeRunId: null,
      runResults: {},
      workflows: [a, b],
      profiles: [],
    });
    render(<RunsView />);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const box = screen.getByRole('combobox', { name: 'Workflow' });
    await user.selectOptions(box, 'wf-a');
    const history = screen.getByRole('region', { name: 'Run history' });
    await waitFor(() => expect(history).toHaveTextContent('Waiting'));
    search.mockResolvedValue([{ ...older, status: 'succeeded' }]);
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    await waitFor(() => expect(history).toHaveTextContent('Succeeded'));
    const calls = search.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(search).toHaveBeenCalledTimes(calls);

    act(() => useAppStore.setState({ workflows: [b] }));
    expect(box).toHaveDisplayValue('Deleted workflow');
    await user.selectOptions(box, '');
    expect(screen.queryByRole('combobox', { name: 'Workflow' })).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('returns from a run to the list, which a phone shows one at a time', async () => {
  const backend = __setMockBackendForTests();
  const run = liveRun('only', 'succeeded');
  vi.spyOn(backend, 'listRuns').mockResolvedValue([run]);
  vi.spyOn(backend, 'getRunResults').mockResolvedValue([]);
  vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue(null);
  useAppStore.setState({
    runs: [run],
    activeRunId: 'only',
    runResults: { only: [] },
    workflows: [],
    profiles: [],
  });
  const { container } = render(<RunsView />);
  expect(container.querySelector('.runs-view')).toHaveClass('one-run');
  // The row that opened it is gone on a phone. Keep the keyboard on the page.
  expect(screen.getByRole('region', { name: 'Run details' })).toHaveFocus();
  await userEvent.setup().click(screen.getByRole('button', { name: /All runs/ }));
  expect(container.querySelector('.runs-view')).not.toHaveClass('one-run');
  await waitFor(() => {
    expect(screen.getByRole('region', { name: 'Run history' })).toHaveFocus();
  });
});

it('keeps the name that a person gave a step in every language', async () => {
  const backend = __setMockBackendForTests();
  const run: StoredRun = {
    id: 'german-run',
    workflowId: 'german',
    status: 'succeeded',
    startedAt: '2026-12-24T10:00:00.000Z',
    finishedAt: '2026-12-24T10:01:00.000Z',
  };
  const position = { x: 0, y: 0 };
  vi.spyOn(backend, 'listRuns').mockResolvedValue([run]);
  vi.spyOn(backend, 'getRunResults').mockResolvedValue(
    ['own', 'unnamed'].map((nodeId, id) => ({
      id,
      runId: run.id,
      nodeId,
      status: 'succeeded',
      stdout: '',
      stderr: '',
      startedAt: run.startedAt,
    })),
  );
  vi.spyOn(backend, 'getRunFindings').mockResolvedValue([]);
  vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue({
    ...createEmptyWorkflow('Letters'),
    id: 'german',
    nodes: [
      { id: 'own', type: 'agent', label: 'Saved', position, config: {} },
      { id: 'unnamed', type: 'agent', position, config: {} },
    ],
    edges: [{ id: 'e', source: 'own', target: 'unnamed' }],
  });
  useAppStore.setState({
    runs: [run],
    activeRunId: run.id,
    runResults: {},
    workflows: [],
    profiles: [],
  });
  await setLanguage('de');
  setWordsForTests('de', { Saved: 'Gespeichert', 'AI step': 'KI-Schritt' });
  try {
    render(<RunsView />);
    const names = (): (string | null)[] =>
      [...document.querySelectorAll('.run-step-title')].map((one) => one.textContent);
    await waitFor(() => expect(names()).toEqual(['Saved', 'KI-Schritt']));
  } finally {
    setWordsForTests('de', null);
    await setLanguage('en');
  }
});
