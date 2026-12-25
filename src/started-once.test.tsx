// A run that has begun is never offered to begin once more (v1.2.0).
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi, type MockInstance } from 'vitest';
import { ConfirmHost } from './components/ConfirmDialog';
import { RunsView } from './components/RunsView';
import { WorkflowsView } from './components/WorkflowsView';
import { __setMockBackendForTests, type Backend } from './lib/backend';
import { createEmptyWorkflow, type StoredWorkflow } from './lib/workflow';
import { useAppStore } from './store';

vi.mock('./components/WorkflowCanvas', () => ({ WorkflowCanvas: () => null }));

let backend: ReturnType<typeof __setMockBackendForTests>;
let stored: StoredWorkflow;
let list: MockInstance<Backend['listRuns']>;
const late = (): Promise<never> => Promise.reject(new Error('The computer is slow.'));
const user = userEvent.setup();
const press = (name: string | RegExp): Promise<void> =>
  user.click(screen.getByRole('button', { name }));
const notices = (): string[] =>
  useAppStore
    .getState()
    .uiNotices.map(({ content }) => (typeof content === 'string' ? content : ''));

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Letters');
  workflow.inputs = [{ name: 'topic', default: 'News' }];
  stored = await backend.saveWorkflow(workflow);
  list = vi.spyOn(backend, 'listRuns');
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    activeRunId: null,
    runs: [],
    runResults: {},
    runResultStatus: {},
    profiles: [],
    validation: [],
    workflowSaveStates: {},
    overlayRunId: null,
    overlayWorkflow: null,
    pendingIntent: null,
    uiNotices: [],
    view: 'workflows',
  });
});

const oneStarted = async (starts: ReturnType<typeof vi.fn>): Promise<void> => {
  await waitFor(() => expect(notices().join()).toMatch(/^The run has started, but/));
  expect(starts).toHaveBeenCalledOnce();
  const { runId } = (await starts.mock.results[0]?.value) as { runId: string };
  expect(useAppStore.getState().activeRunId).toBe(runId);
  // The next look shows it.
  list.mockRestore();
  await act(() => useAppStore.getState().refreshRuns());
  expect(useAppStore.getState().runs.map(({ id }) => id)).toContain(runId);
};

it.each([true, false])(
  'closes the start form when only the look afterwards fails (form: %s)',
  async (hasForm) => {
    if (!hasForm) {
      const { inputs: _inputs, ...plain } = stored.definition;
      stored = await backend.saveWorkflow(plain, stored.updatedAt);
      useAppStore.setState({ workflows: [stored] });
    }
    const starts = vi.spyOn(backend, 'runWorkflow');
    list.mockImplementation(late);
    render(<WorkflowsView />);
    await press('▶ Run');
    if (hasForm) await press('Start run');
    await oneStarted(starts);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(useAppStore.getState().view).toBe('runs');
  },
);

it('goes on with a failed run once', async () => {
  const { runId } = await backend.runWorkflow(stored.id, {}, {});
  await backend.cancelRun(runId).catch(() => false);
  const failed = await backend.getRun(runId);
  if (failed === null) throw new Error('fixture');
  const run = { ...failed, status: 'failed' as const };
  vi.spyOn(backend, 'getRun').mockImplementation((id) =>
    Promise.resolve(id === runId ? run : { ...run, id, status: 'succeeded' }),
  );
  list.mockResolvedValue([run]);
  vi.spyOn(backend, 'waysOn').mockResolvedValue({ again: [] });
  const starts = vi.spyOn(backend, 'goOnWithRun').mockResolvedValue({ runId: 'next' });
  useAppStore.setState({ view: 'runs', runs: [run], activeRunId: runId });
  render(
    <>
      <RunsView />
      <ConfirmHost />
    </>,
  );
  const on = await screen.findByRole('button', { name: /^Go on/ });
  await waitFor(() => expect(on).toBeEnabled());
  list.mockImplementation(late);
  await user.click(on);
  await waitFor(() => expect(notices().join()).toMatch(/^The run has started, but/));
  expect(starts).toHaveBeenCalledOnce();
  expect(useAppStore.getState().activeRunId).toBe('next');
  // The failed run and its button are gone, so nobody presses it again.
  expect(screen.queryByRole('button', { name: /^Go on/ })).toBeNull();
});

it('starts at once after a change, also when the computer leaves empty fields out', async () => {
  const starts = vi.spyOn(backend, 'runWorkflow');
  const save = backend.saveWorkflow.bind(backend);
  vi.spyOn(backend, 'saveWorkflow').mockImplementation(async (...args) => {
    const { limits: _limits, ...kept } = (await save(...args)).definition;
    return { ...(await save(kept)), definition: kept };
  });
  render(<WorkflowsView />);
  await press('▶ Run');
  act(() =>
    useAppStore.getState().updateActiveWorkflow({ ...stored.definition, limits: {} }),
  );
  await press('Start run');
  await waitFor(() => expect(starts).toHaveBeenCalledOnce());
});

it('does not start without a setting that an older computer dropped', async () => {
  const starts = vi.spyOn(backend, 'runWorkflow');
  const save = backend.saveWorkflow.bind(backend);
  vi.spyOn(backend, 'saveWorkflow').mockImplementation((workflow, ...more) => {
    const { defaults: _defaults, ...kept } = workflow;
    return save(kept, ...more);
  });
  render(<WorkflowsView />);
  await press('▶ Run');
  act(() =>
    useAppStore
      .getState()
      .updateActiveWorkflow({ ...stored.definition, defaults: { language: 'nl' } }),
  );
  await press('Start run');
  expect(
    (await screen.findAllByText(/^The workflow changed in the meantime\./)).length,
  ).toBeGreaterThan(0);
  expect(starts).not.toHaveBeenCalled();
});

it('starts only the version that the person saw', async () => {
  const starts = vi.spyOn(backend, 'runWorkflow');
  const validate = backend.validateWorkflow.bind(backend);
  render(<WorkflowsView />);
  await press('▶ Run');
  vi.spyOn(backend, 'validateWorkflow').mockImplementationOnce(async (workflow) => {
    // Another device saves a change while this window checks the workflow.
    const changed = { ...stored.definition, name: 'Letters to all' };
    await backend.saveWorkflow(changed, stored.updatedAt);
    await act(() => useAppStore.getState().refreshWorkflows());
    return validate(workflow);
  });
  await press('Start run');
  expect(
    (await screen.findAllByText(/^The workflow changed in the meantime\./)).length,
  ).toBeGreaterThan(0);
  expect(starts).not.toHaveBeenCalled();
  // Now they see it, and press again.
  expect(
    screen.getByRole('heading', { name: 'Start run · Letters to all' }),
  ).toBeVisible();
  await press('Start run');
  await waitFor(() => expect(starts).toHaveBeenCalledOnce());
  const now = await backend.getWorkflow(stored.id);
  expect(starts.mock.calls[0]?.[3]).toBe(now?.updatedAt);
});
