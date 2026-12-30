import { afterEach, expect, it, vi } from 'vitest';
import { __setMockBackendForTests, type Backend } from './lib/backend';
import { createEmptyWorkflow, type Workflow } from './lib/workflow';
import type {
  StoredNodeResult,
  StoredRun,
  StoredWorkflow,
  ValidationIssue,
} from './lib/workflow';
import { openWindow } from './lib/windows';
import { sameNodeResults, saveOpenEdits, useAppStore } from './store';
afterEach(() => vi.restoreAllMocks());

it('keeps edits made while an older save is pending', async () => {
  const backend = __setMockBackendForTests();
  const wf = createEmptyWorkflow('Before save');
  const stored = await backend.saveWorkflow(wf);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: wf.id,
    overlayRunId: null,
    validation: [],
  });
  let finish: (value: StoredWorkflow) => void = () => {};
  const save = vi.spyOn(backend, 'saveWorkflow').mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const saving = useAppStore.getState().saveActiveWorkflow();
  await vi.waitFor(() => expect(save).toHaveBeenCalled());
  useAppStore.getState().updateActiveWorkflow({ ...wf, name: 'New draft' });
  finish(stored);
  await saving;
  expect(useAppStore.getState().workflows[0]?.definition.name).toBe('New draft');
});

it('does not apply saved validation after selecting another workflow', async () => {
  const backend = __setMockBackendForTests();
  const first = await backend.saveWorkflow(createEmptyWorkflow('First'));
  const second = await backend.saveWorkflow(createEmptyWorkflow('Second'));
  useAppStore.setState({
    workflows: [first, second],
    activeWorkflowId: first.id,
    overlayRunId: null,
    validation: [],
  });
  let finish: (value: ValidationIssue[]) => void = () => {};
  const validate = vi.spyOn(backend, 'validateWorkflow').mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const saving = useAppStore.getState().saveActiveWorkflow();
  await vi.waitFor(() => expect(validate).toHaveBeenCalled());
  useAppStore.getState().selectWorkflow(second.id);
  finish([{ code: 'old-error', severity: 'error', message: 'First workflow only' }]);
  await saving;
  expect(useAppStore.getState().activeWorkflowId).toBe(second.id);
  expect(useAppStore.getState().validation).toEqual([]);
});

it('persists overlapping saves in request order', async () => {
  const backend = __setMockBackendForTests();
  const wf = createEmptyWorkflow('Before saves');
  const stored = await backend.saveWorkflow(wf);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: wf.id,
    overlayRunId: null,
    validation: [],
  });
  const save = backend.saveWorkflow.bind(backend);
  let release: () => void = () => {};
  let started: () => void = () => {};
  const firstStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  vi.spyOn(backend, 'saveWorkflow').mockImplementationOnce(async (workflow) => {
    started();
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return save(workflow);
  });
  useAppStore.getState().updateActiveWorkflow({ ...wf, name: 'First edit' });
  const first = useAppStore.getState().saveActiveWorkflow();
  await firstStarted;
  useAppStore.getState().updateActiveWorkflow({ ...wf, name: 'Latest edit' });
  const second = useAppStore.getState().saveActiveWorkflow();
  await Promise.resolve();
  release();
  await Promise.all([first, second]);
  expect((await backend.getWorkflow(wf.id))?.name).toBe('Latest edit');
  expect(useAppStore.getState().workflows[0]?.name).toBe('Latest edit');
});

it('reports cancelled same-run navigation even when its previous overlay remains', async () => {
  const backend = __setMockBackendForTests();
  const wf = createEmptyWorkflow('Cancelled');
  await backend.saveWorkflow(wf);
  const { runId } = await backend.runWorkflow(wf.id);
  await useAppStore.getState().openRunOnCanvas(runId);
  const getRun = backend.getRun.bind(backend);
  let release: () => void = () => {};
  vi.spyOn(backend, 'getRun').mockImplementation(
    (id) =>
      new Promise((resolve) => {
        release = () => {
          void getRun(id).then(resolve);
        };
      }),
  );
  const request = useAppStore.getState().openRunOnCanvas(runId);
  useAppStore.getState().setView('automations');
  release();
  expect(await request).toBe(false);
  expect(useAppStore.getState().view).toBe('automations');
  expect(useAppStore.getState().overlayRunId).toBe(runId);
});
it('opens the immutable snapshot and rejects missing runs without replacing it', async () => {
  const backend = __setMockBackendForTests();
  const wf = createEmptyWorkflow('Original');
  await backend.saveWorkflow(wf);
  const { runId } = await backend.runWorkflow(wf.id);
  await backend.saveWorkflow({ ...wf, name: 'Changed', nodes: [] });
  await useAppStore.getState().openRunOnCanvas(runId);
  expect(useAppStore.getState().overlayWorkflow?.name).toBe('Original');
  expect(useAppStore.getState().view).toBe('workflows');
  await expect(useAppStore.getState().openRunOnCanvas('missing')).rejects.toThrow(
    'Unknown run',
  );
  expect(useAppStore.getState().overlayRunId).toBe(runId);
  useAppStore.getState().selectWorkflow(wf.id);
  expect(useAppStore.getState().overlayWorkflow).toBeNull();
});
it('does not let a slow old navigation overwrite the latest run', async () => {
  const backend = __setMockBackendForTests();
  const wf = createEmptyWorkflow('Concurrent');
  await backend.saveWorkflow(wf);
  const a = await backend.runWorkflow(wf.id);
  const b = await backend.runWorkflow(wf.id);
  const getRun = backend.getRun.bind(backend);
  const original = (id: string): ReturnType<typeof backend.getRun> => getRun(id);
  let release: () => void = () => {};
  vi.spyOn(backend, 'getRun').mockImplementation((id) =>
    id === a.runId
      ? new Promise((resolve) => {
          release = () => {
            void original(id).then(resolve);
          };
        })
      : original(id),
  );
  const first = useAppStore.getState().openRunOnCanvas(a.runId);
  await useAppStore.getState().openRunOnCanvas(b.runId);
  release();
  await first;
  expect(useAppStore.getState().overlayRunId).toBe(b.runId);
});

it('prevents edits and saves of snapshot definitions and ignores stale refreshes', async () => {
  const backend = __setMockBackendForTests();
  const wf = createEmptyWorkflow('Saved');
  await backend.saveWorkflow(wf);
  const stored = await backend.getWorkflow(wf.id);
  useAppStore.setState({
    workflows: stored === null ? [] : [stored],
    activeWorkflowId: wf.id,
  });
  const { runId } = await backend.runWorkflow(wf.id);
  await useAppStore.getState().openRunOnCanvas(runId);
  const save = vi.spyOn(backend, 'saveWorkflow');
  useAppStore.getState().updateActiveWorkflow({ ...wf, name: 'Wrong' });
  await useAppStore.getState().saveActiveWorkflow();
  expect(save).not.toHaveBeenCalled();
  expect(useAppStore.getState().workflows[0]?.name).toBe('Saved');
  let resolve: (value: []) => void = () => {};
  vi.spyOn(backend, 'getRunResults').mockImplementation(
    () =>
      new Promise<[]>((r) => {
        resolve = r;
      }),
  );
  // The answer to an earlier look comes after the one to a later look.
  const row = { nodeId: 'start' } as never;
  const early = useAppStore.getState().refreshRunOverlay();
  const answerEarly = resolve as (value: unknown[]) => void;
  const late = useAppStore.getState().refreshRunOverlay();
  (resolve as (value: unknown[]) => void)([row]);
  await late;
  answerEarly([]);
  await early;
  expect(useAppStore.getState().overlayResults).toEqual([row]);
  const refresh = useAppStore.getState().refreshRunOverlay();
  useAppStore.getState().selectWorkflow(wf.id);
  resolve([]);
  await refresh;
  expect(useAppStore.getState().overlayRunId).toBeNull();
});

it('observes only concrete command changes after successful saves', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const wf = createEmptyWorkflow('Observed');
  wf.defaults = { repoDir: '/project' };
  wf.nodes.push({
    id: 'test',
    type: 'command',
    label: 'Tests',
    position: { x: 0, y: 0 },
    config: { executable: 'sh', args: ['-c', 'make old'] },
  });
  const stored = await backend.saveWorkflow(wf);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: wf.id,
    overlayRunId: null,
  });
  const updated = structuredClone(wf);
  const n = updated.nodes.find((n) => n.id === 'test');
  if (!n) throw new Error('fixture');
  n.config.args = ['-c', 'make test'];
  const observe = vi.spyOn(backend, 'observeEdits');
  useAppStore.getState().updateActiveWorkflow(updated);
  await useAppStore.getState().saveActiveWorkflow();
  expect(observe).toHaveBeenCalledWith([
    { scope: 'repo:/project', field: 'testCommand', from: 'make old', to: 'make test' },
  ]);
  observe.mockClear();
  await useAppStore.getState().saveActiveWorkflow();
  expect(observe).not.toHaveBeenCalled();
});

it('autosaves every edit after leaving the workflow and reports persistence state', async () => {
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Autosave'));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    overlayRunId: null,
  });
  useAppStore
    .getState()
    .updateActiveWorkflow({ ...stored.definition, name: 'Edited without blur' });
  expect(useAppStore.getState().workflowSaveStates[stored.id]?.status).toBe('saving');
  useAppStore.getState().selectWorkflow(null);
  await vi.waitFor(async () =>
    expect((await backend.getWorkflow(stored.id))?.name).toBe('Edited without blur'),
  );
  expect(useAppStore.getState().workflowSaveStates[stored.id]?.status).toBe('saved');
});

it('retains failed autosave drafts across refresh and retries their latest edits', async () => {
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Retry'));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    overlayRunId: null,
  });
  vi.spyOn(backend, 'saveWorkflow').mockRejectedValueOnce(new Error('Disk busy'));
  useAppStore
    .getState()
    .updateActiveWorkflow({ ...stored.definition, name: 'Unsaved draft' });
  await vi.waitFor(() =>
    expect(useAppStore.getState().workflowSaveStates[stored.id]?.status).toBe('error'),
  );
  expect(useAppStore.getState().workflowSaveStates[stored.id]?.error).toContain(
    'Disk busy',
  );
  await useAppStore.getState().refreshWorkflows();
  expect(useAppStore.getState().workflows.find((w) => w.id === stored.id)?.name).toBe(
    'Unsaved draft',
  );
  await useAppStore.getState().retryWorkflowSave(stored.id);
  expect((await backend.getWorkflow(stored.id))?.name).toBe('Unsaved draft');
  expect(useAppStore.getState().workflowSaveStates[stored.id]?.status).toBe('saved');
});

it('preserves a newer draft when a workflow list request returns stale data', async () => {
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Refresh race'));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    overlayRunId: null,
  });
  let release: (value: StoredWorkflow[]) => void = () => {};
  vi.spyOn(backend, 'listWorkflows').mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const refresh = useAppStore.getState().refreshWorkflows();
  useAppStore
    .getState()
    .updateActiveWorkflow({ ...stored.definition, name: 'Latest draft' });
  await useAppStore.getState().saveActiveWorkflow();
  release([stored]);
  await refresh;
  expect(useAppStore.getState().workflows.find((w) => w.id === stored.id)?.name).toBe(
    'Latest draft',
  );
});

it('keeps the newest Runs refresh when older list requests finish last', async () => {
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Run refresh'));
  const first = await backend.runWorkflow(stored.id);
  const older = await backend.listRuns(100);
  const second = await backend.runWorkflow(stored.id);
  const latest = await backend.listRuns(100);
  let release: (value: typeof older) => void = () => {};
  vi.spyOn(backend, 'listRuns').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  useAppStore.setState({ activeRunId: first.runId });
  const request = useAppStore.getState().refreshRuns();
  await useAppStore.getState().refreshRuns();
  release(older);
  await request;
  expect(useAppStore.getState().runs.map((r) => r.id)).toEqual(latest.map((r) => r.id));
  expect(useAppStore.getState().runs.some((r) => r.id === second.runId)).toBe(true);
  expect(useAppStore.getState().activeRunId).toBe(first.runId);
});

it('deletes a workflow after its pending autosave and prevents draft resurrection', async () => {
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Delete pending'));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    overlayRunId: null,
    selectedNodeId: stored.definition.nodes[0]?.id ?? null,
  });
  const save = backend.saveWorkflow.bind(backend);
  let release: () => void = () => {};
  let started: () => void = () => {};
  const startedSaving = new Promise<void>((resolve) => {
    started = resolve;
  });
  vi.spyOn(backend, 'saveWorkflow').mockImplementationOnce(async (definition) => {
    started();
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return save(definition);
  });
  useAppStore
    .getState()
    .updateActiveWorkflow({ ...stored.definition, name: 'Pending before delete' });
  const saving = useAppStore.getState().saveActiveWorkflow();
  await startedSaving;
  const deleting = useAppStore.getState().deleteWorkflow(stored.id);
  useAppStore
    .getState()
    .updateActiveWorkflow({ ...stored.definition, name: 'Late edit during deletion' });
  release();
  await saving;
  expect(await deleting).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 400));
  await useAppStore.getState().refreshWorkflows();
  expect(await backend.getWorkflow(stored.id)).toBeNull();
  expect(useAppStore.getState().workflows.some((w) => w.id === stored.id)).toBe(false);
  expect(useAppStore.getState().workflowSaveStates[stored.id]).toBeUndefined();
  expect(useAppStore.getState().selectedNodeId).toBeNull();
});

it('keeps a failed deletion draft available for saving and retry', async () => {
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Failed deletion'));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    overlayRunId: null,
  });
  useAppStore
    .getState()
    .updateActiveWorkflow({ ...stored.definition, name: 'Retained draft' });
  vi.spyOn(backend, 'deleteWorkflow').mockRejectedValueOnce(new Error('Disk busy'));
  await expect(useAppStore.getState().deleteWorkflow(stored.id)).rejects.toThrow(
    'Disk busy',
  );
  expect(useAppStore.getState().workflows.find((w) => w.id === stored.id)?.name).toBe(
    'Retained draft',
  );
  expect(useAppStore.getState().workflowSaveStates[stored.id]?.status).toBe('error');
  await useAppStore.getState().retryWorkflowSave(stored.id);
  expect((await backend.getWorkflow(stored.id))?.name).toBe('Retained draft');
});

it('ignores a workflow list captured before a successful deletion', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(
    createEmptyWorkflow('Deleted during refresh'),
  );
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    overlayRunId: null,
    workflowSaveStates: {},
  });
  let finish: (rows: StoredWorkflow[]) => void = () => {};
  vi.spyOn(backend, 'listWorkflows').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const loading = useAppStore.getState().refreshWorkflows();
  await useAppStore.getState().deleteWorkflow(stored.id);
  finish([stored]);
  await loading;
  expect(useAppStore.getState().workflows).toEqual([]);
  expect(useAppStore.getState().activeWorkflowId).toBeNull();
  expect(await backend.getWorkflow(stored.id)).toBeNull();
});

it('ignores an older result response for the same selected run', async () => {
  const backend = __setMockBackendForTests();
  const row = {
    id: 1,
    runId: 'selected-run',
    nodeId: 'step',
    status: 'succeeded',
    stdout: 'current',
    stderr: '',
    startedAt: new Date().toISOString(),
  };
  let finish: (rows: (typeof row)[]) => void = () => {};
  vi.spyOn(backend, 'getRunResults')
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue([row]);
  const oldRequest = useAppStore.getState().selectRun('selected-run');
  await useAppStore.getState().selectRun('selected-run');
  finish([{ ...row, stdout: 'stale' }]);
  await oldRequest;
  expect(useAppStore.getState().runResults['selected-run']).toEqual([row]);
});

it('does not save a different workflow when a supplied draft no longer matches selection', async () => {
  const backend = __setMockBackendForTests();
  const source = await backend.saveWorkflow(createEmptyWorkflow('Source'));
  const selected = await backend.saveWorkflow(createEmptyWorkflow('Selected'));
  useAppStore.setState({
    workflows: [source, selected],
    activeWorkflowId: selected.id,
    overlayRunId: null,
  });
  const save = vi.spyOn(backend, 'saveWorkflow');
  expect(
    await useAppStore
      .getState()
      .saveActiveWorkflow({ ...source.definition, name: 'Late source edit' }),
  ).toBeUndefined();
  expect(save).not.toHaveBeenCalled();
  expect((await backend.getWorkflow(selected.id))?.name).toBe('Selected');
});

it('removes only the finished run’s approval popup and keeps both inbox entries', async () => {
  const backend = __setMockBackendForTests();
  const run: StoredRun = {
    id: 'first',
    startedAt: '2026-12-17T00:00:00Z',
    status: 'paused',
    workflowId: 'a',
  };
  const second = { ...run, id: 'second' };
  const inbox = [run, second].map(({ id }, i) => ({
    id: i,
    kind: 'approval',
    title: 'Approval needed',
    body: 'Waiting',
    runId: id,
    read: false,
    createdAt: run.startedAt,
  }));
  useAppStore.setState({
    runs: [run, second],
    activeRunId: null,
    uiNotices: [],
    notificationSnapshotLoaded: true,
    seenNotificationIds: [],
  });
  vi.spyOn(backend, 'listNotifications').mockResolvedValue(inbox);
  await useAppStore.getState().refreshNotifications();
  expect(useAppStore.getState().uiNotices).toHaveLength(2);
  vi.spyOn(backend, 'listRuns').mockResolvedValue([
    { ...run, status: 'succeeded' },
    second,
  ]);
  await useAppStore.getState().refreshRuns();
  expect(useAppStore.getState().uiNotices.map((n) => n.group)).toEqual([
    'approval:second',
  ]);
  expect(useAppStore.getState().notifications).toEqual(inbox);
});
it('shows new inbox notifications once with their severity and preserves inbox history', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const old = {
    id: 1,
    kind: 'success',
    title: 'Old result',
    body: 'Done',
    createdAt: '2026-10-05T12:00:00Z',
    read: false,
  };
  const failure = { ...old, id: 2, kind: 'failure', title: 'Run failed' };
  const success = { ...old, id: 3, title: 'New result' };
  const list = vi.spyOn(backend, 'listNotifications').mockResolvedValue([old]);
  useAppStore.setState({
    notifications: [],
    notificationSnapshotLoaded: false,
    seenNotificationIds: [],
    uiNotices: [],
  });
  await useAppStore.getState().refreshNotifications();
  expect(useAppStore.getState().uiNotices).toEqual([]);
  list.mockResolvedValue([success, failure, old]);
  await useAppStore.getState().refreshNotifications();
  const notices = useAppStore.getState().uiNotices;
  expect(notices.map((n) => [n.content, n.variant])).toEqual([
    ['Run failed: Done', 'error'],
  ]);
  for (const notice of notices) useAppStore.getState().removeUiNotice(notice.id);
  await useAppStore.getState().refreshNotifications();
  expect(useAppStore.getState().uiNotices).toEqual([]);
  expect(useAppStore.getState().notifications).toEqual([success, failure, old]);
  // A long one is cut, and with the Inbox open it does not stay in the way.
  const long = {
    ...old,
    id: 4,
    kind: 'message',
    title: 'Offer',
    body: 'A line\n'.repeat(80),
  };
  useAppStore.setState({ view: 'inbox' });
  list.mockResolvedValue([long, success, failure, old]);
  await useAppStore.getState().refreshNotifications();
  const [notice] = useAppStore.getState().uiNotices;
  expect(notice?.variant).toBe('info');
  expect(notice?.content).toMatch(/^Offer: A line A line .{0,170}…$/);
  useAppStore.setState({ view: 'home', uiNotices: [] });
});

function resultRow(
  runId: string,
  overrides: Partial<StoredNodeResult> = {},
): StoredNodeResult {
  return {
    id: 1,
    runId,
    nodeId: 'review',
    status: 'succeeded',
    stdout: 'same output',
    stderr: '',
    startedAt: '2026-10-08T10:00:00Z',
    attempt: 1,
    durationMs: 40,
    structuredJson: '{"agentUsage":{"input_tokens":3}}',
    ...overrides,
  };
}

it('compares every result field, never just output length', () => {
  const row = resultRow('r');
  expect(sameNodeResults([row], [{ ...row }])).toBe(true);
  for (const change of [
    { stdout: 'same outpuT' },
    { attempt: 2 },
    { durationMs: 41 },
    { structuredJson: '{"agentUsage":{"input_tokens":4}}' },
    { finishedAt: '2026-10-08T10:01:00Z' },
    { status: 'failed' },
  ]) {
    expect(sameNodeResults([row], [{ ...row, ...change }])).toBe(false);
  }
  expect(sameNodeResults([row], [row, { ...row, id: 2 }])).toBe(false);
});

it('keeps identical results, records the fetched status and replaces changed metadata', async () => {
  const backend = __setMockBackendForTests();
  const first = resultRow('kept');
  const results = vi.spyOn(backend, 'getRunResults').mockResolvedValue([{ ...first }]);
  useAppStore.setState({
    runs: [
      { id: 'kept', workflowId: 'wf', status: 'running', startedAt: first.startedAt },
    ],
    activeRunId: null,
    runResults: {},
    runResultStatus: {},
  });
  await useAppStore.getState().selectRun('kept');
  const cached = useAppStore.getState().runResults.kept;
  expect(useAppStore.getState().runResultStatus.kept).toBe('running');
  await useAppStore.getState().selectRun('kept');
  expect(useAppStore.getState().runResults.kept).toBe(cached);
  useAppStore.setState({
    runs: [
      { id: 'kept', workflowId: 'wf', status: 'succeeded', startedAt: first.startedAt },
    ],
  });
  const later = resultRow('kept', { id: 2 });
  results.mockResolvedValue([{ ...first }, later]);
  await useAppStore.getState().selectRun('kept');
  // Only what is new is drawn again.
  expect(useAppStore.getState().runResults.kept?.[0]).toBe(cached?.[0]);
  expect(useAppStore.getState().runResults.kept?.[1]).toEqual(later);
  results.mockResolvedValue([{ ...first, attempt: 2 }]);
  await useAppStore.getState().selectRun('kept');
  expect(useAppStore.getState().runResults.kept).not.toBe(cached);
  expect(useAppStore.getState().runResults.kept?.[0]?.attempt).toBe(2);
  expect(useAppStore.getState().runResultStatus.kept).toBe('succeeded');
});

it('forgets the steps of runs that ended long ago, and keeps those that still work', async () => {
  const backend = __setMockBackendForTests();
  vi.spyOn(backend, 'getRunResults').mockImplementation((id) =>
    Promise.resolve([resultRow(id)]),
  );
  const ids = ['live', ...Array.from({ length: 9 }, (_, i) => `ended-${String(i)}`)];
  useAppStore.setState({
    runs: ids.map((id) => ({
      id,
      workflowId: 'wf',
      status: id === 'live' ? 'running' : 'succeeded',
      startedAt: '2026-10-08T10:00:00Z',
    })),
    activeRunId: null,
    runResults: {},
    runResultStatus: {},
  });
  for (const id of ids) await useAppStore.getState().selectRun(id);
  const kept = ['live', 'ended-3', 'ended-4', 'ended-5', 'ended-6', 'ended-7', 'ended-8'];
  expect(Object.keys(useAppStore.getState().runResults)).toEqual(kept);
  expect(Object.keys(useAppStore.getState().runResultStatus)).toEqual(kept);
  // Opened again, it is read again.
  await useAppStore.getState().selectRun('ended-0');
  expect(useAppStore.getState().runResults['ended-0']).toHaveLength(1);
});

it('keeps the lists that are there when a refresh says the same', async () => {
  const backend = __setMockBackendForTests();
  const run = {
    id: 'same',
    workflowId: 'wf',
    status: 'running' as const,
    startedAt: '2026-10-08T10:00:00Z',
  };
  const runs = vi
    .spyOn(backend, 'listRuns')
    .mockImplementation(() => Promise.resolve([{ ...run }]));
  vi.spyOn(backend, 'listActiveRuns').mockImplementation(() =>
    Promise.resolve([{ ...run }]),
  );
  useAppStore.setState({ runs: [], activeRuns: [], activeRunId: null });
  const refresh = async (): Promise<ReturnType<typeof useAppStore.getState>> => {
    const store = useAppStore.getState();
    await store.refreshRuns();
    await store.refreshActiveRuns();
    await store.refreshNotifications();
    return useAppStore.getState();
  };
  const first = await refresh();
  const second = await refresh();
  expect(second.runs).toBe(first.runs);
  expect(second.activeRuns).toBe(first.activeRuns);
  expect(second.notifications).toBe(first.notifications);
  runs.mockResolvedValue([{ ...run, status: 'succeeded' }]);
  expect((await refresh()).runs[0]?.status).toBe('succeeded');
});

it('rapid run selection keeps the newest selection and ignores late responses', async () => {
  const backend = __setMockBackendForTests();
  const pending = new Map<string, (rows: ReturnType<typeof resultRow>[]) => void>();
  vi.spyOn(backend, 'getRunResults').mockImplementation(
    (id) =>
      new Promise((resolve) => {
        pending.set(id, resolve);
      }),
  );
  useAppStore.setState({
    runs: [],
    activeRunId: null,
    runResults: {},
    runResultStatus: {},
  });
  const first = useAppStore.getState().selectRun('first');
  const second = useAppStore.getState().selectRun('second');
  pending.get('second')?.([resultRow('second')]);
  await second;
  pending.get('first')?.([resultRow('first')]);
  await first;
  expect(useAppStore.getState().activeRunId).toBe('second');
  expect(useAppStore.getState().runResults.first).toBeUndefined();
  expect(useAppStore.getState().runResults.second?.[0]?.runId).toBe('second');
});

it('openRunInRuns selects the exact run in Runs without touching the canvas overlay', async () => {
  const backend = __setMockBackendForTests();
  const wf = createEmptyWorkflow('Inbox run');
  await backend.saveWorkflow(wf);
  const { runId } = await backend.runWorkflow(wf.id);
  const overlayBefore = useAppStore.getState().overlayRunId;
  useAppStore.setState({ view: 'inbox', runs: [], activeRunId: null, runResults: {} });
  expect(await useAppStore.getState().openRunInRuns(runId)).toBe(true);
  const state = useAppStore.getState();
  expect(state.view).toBe('runs');
  expect(state.activeRunId).toBe(runId);
  expect(state.runs.some((run) => run.id === runId)).toBe(true);
  expect(state.runResults[runId]).toBeDefined();
  expect(state.overlayRunId).toBe(overlayBefore);
  await expect(useAppStore.getState().openRunInRuns('missing')).rejects.toThrow(
    'Unknown run',
  );
});

it('openRunInRuns keeps the newest navigation when an older fetch finishes last', async () => {
  const backend = __setMockBackendForTests();
  const wf = createEmptyWorkflow('Navigation race');
  await backend.saveWorkflow(wf);
  const a = await backend.runWorkflow(wf.id);
  const b = await backend.runWorkflow(wf.id);
  const realGetRun = backend.getRun.bind(backend);
  const realGetResults = backend.getRunResults.bind(backend);
  let releaseA!: (run: StoredRun | null) => void;
  vi.spyOn(backend, 'getRun').mockImplementation((id) =>
    id === a.runId
      ? new Promise((resolve) => {
          releaseA = resolve;
        })
      : realGetRun(id),
  );
  vi.spyOn(backend, 'getRunResults').mockImplementation((id) =>
    id === a.runId ? new Promise<StoredNodeResult[]>(() => {}) : realGetResults(id),
  );
  useAppStore.setState({ view: 'inbox', runs: [], activeRunId: null, runResults: {} });
  const first = useAppStore.getState().openRunInRuns(a.runId);
  await useAppStore.getState().openRunInRuns(b.runId);
  releaseA(await realGetRun(a.runId));
  expect(await first).toBe(false);
  expect(useAppStore.getState().activeRunId).toBe(b.runId);
  expect(useAppStore.getState().view).toBe('runs');
});

it('refreshRuns retains the selected run missing from the recent list', async () => {
  const backend = __setMockBackendForTests();
  const wf = createEmptyWorkflow('Retained run');
  await backend.saveWorkflow(wf);
  const first = await backend.runWorkflow(wf.id);
  const second = await backend.runWorkflow(wf.id);
  const newest = await backend.getRun(second.runId);
  if (newest === null) throw new Error('mock run went missing');
  vi.spyOn(backend, 'listRuns').mockResolvedValue([newest]);
  useAppStore.setState({ runs: [], activeRunId: first.runId });
  await useAppStore.getState().refreshRuns();
  const runs = useAppStore.getState().runs;
  expect(runs.some((run) => run.id === first.runId)).toBe(true);
  expect(runs.some((run) => run.id === second.runId)).toBe(true);
  expect(useAppStore.getState().activeRunId).toBe(first.runId);
});

it('refreshRuns falls back to the listed runs when the selected run is gone', async () => {
  const backend = __setMockBackendForTests();
  const wf = createEmptyWorkflow('Deleted run');
  await backend.saveWorkflow(wf);
  const second = await backend.runWorkflow(wf.id);
  const newest = await backend.getRun(second.runId);
  if (newest === null) throw new Error('mock run went missing');
  vi.spyOn(backend, 'listRuns').mockResolvedValue([newest]);
  vi.spyOn(backend, 'getRun').mockResolvedValue(null);
  useAppStore.setState({ runs: [], activeRunId: 'deleted-run' });
  await useAppStore.getState().refreshRuns();
  expect(useAppStore.getState().runs.map((run) => run.id)).toEqual([second.runId]);
});

it('loads Inbox run details before mounting Runs so its refresh cannot cancel navigation', async () => {
  const backend = __setMockBackendForTests();
  const run: StoredRun = {
    id: 'inbox-run',
    workflowId: 'wf',
    status: 'succeeded',
    startedAt: '2026-10-15T10:00:00Z',
  };
  let finish: (rows: StoredNodeResult[]) => void = () => {};
  vi.spyOn(backend, 'getRun').mockResolvedValue(run);
  const loadResults = vi.spyOn(backend, 'getRunResults').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  useAppStore.setState({ view: 'inbox', runs: [], activeRunId: null, runResults: {} });
  const opening = useAppStore.getState().openRunInRuns(run.id);
  await vi.waitFor(() => expect(loadResults).toHaveBeenCalled());
  expect(useAppStore.getState().view).toBe('inbox');
  finish([resultRow(run.id)]);
  expect(await opening).toBe(true);
  expect(useAppStore.getState().view).toBe('runs');
  expect(useAppStore.getState().runResults[run.id]).toEqual([resultRow(run.id)]);
});

it('does not let a pending Inbox fetch replace a newer run selection', async () => {
  const backend = __setMockBackendForTests();
  let finish: (run: StoredRun | null) => void = () => {};
  vi.spyOn(backend, 'getRun').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  vi.spyOn(backend, 'getRunResults').mockResolvedValue([]);
  useAppStore.setState({ view: 'inbox', runs: [], activeRunId: null });
  const opening = useAppStore.getState().openRunInRuns('old');
  await useAppStore.getState().selectRun('new');
  finish({
    id: 'old',
    workflowId: 'wf',
    status: 'succeeded',
    startedAt: '2026-10-15T10:00:00Z',
  });
  expect(await opening).toBe(false);
  expect(useAppStore.getState().activeRunId).toBe('new');
});

it('does not let an older retention refresh drop a newly opened older run', async () => {
  const backend = __setMockBackendForTests();
  const old: StoredRun = {
    id: 'old-a',
    workflowId: 'wf',
    status: 'succeeded',
    startedAt: '2026-10-01T10:00:00Z',
  };
  const newer = { ...old, id: 'old-b' };
  const recent = { ...old, id: 'recent' };
  let finish: (run: StoredRun | null) => void = () => {};
  vi.spyOn(backend, 'listRuns').mockResolvedValue([recent]);
  const getRetainedRun = vi.spyOn(backend, 'getRun').mockImplementation((id) =>
    id === old.id
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : Promise.resolve(newer),
  );
  vi.spyOn(backend, 'getRunResults').mockResolvedValue([]);
  useAppStore.setState({ view: 'inbox', runs: [old], activeRunId: old.id });
  const refresh = useAppStore.getState().refreshRuns();
  await vi.waitFor(() => expect(getRetainedRun).toHaveBeenCalledWith(old.id));
  expect(await useAppStore.getState().openRunInRuns(newer.id)).toBe(true);
  finish(old);
  await refresh;
  expect(useAppStore.getState().activeRunId).toBe(newer.id);
  expect(useAppStore.getState().runs.some((run) => run.id === newer.id)).toBe(true);
});

it('keeps a cached selected older run when its retention fetch temporarily fails', async () => {
  const backend = __setMockBackendForTests();
  const selected: StoredRun = {
    id: 'old',
    workflowId: 'wf',
    status: 'succeeded',
    startedAt: '2026-10-01T10:00:00Z',
  };
  vi.spyOn(backend, 'listRuns').mockResolvedValue([]);
  vi.spyOn(backend, 'getRun').mockRejectedValue(new Error('temporarily unavailable'));
  useAppStore.setState({ runs: [selected], activeRunId: selected.id });
  await useAppStore.getState().refreshRuns();
  expect(useAppStore.getState().runs).toContainEqual(selected);
});

/** Everything saved, without the sample that a new workspace starts with. */
async function savedNames(backend: Backend): Promise<string[]> {
  const names = (await backend.listWorkflows()).map((w) => w.name);
  return names.filter((name) => !name.startsWith('Sample:')).sort();
}

/** A workflow edited here after another window saved it first. */
async function conflicted(
  name: string,
): Promise<{ backend: Backend; stored: StoredWorkflow }> {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow(name));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    overlayRunId: null,
    workflowSaveStates: {},
    uiNotices: [],
  });
  await backend.saveWorkflow({ ...stored.definition, name: 'Saved elsewhere' });
  useAppStore
    .getState()
    .updateActiveWorkflow({ ...stored.definition, name: 'Edited here' });
  await vi.waitFor(() =>
    expect(useAppStore.getState().workflowSaveStates[stored.id]?.conflict).toBe(true),
  );
  return { backend, stored };
}

it('keeps editing during a save conflict without saving over the newer version', async () => {
  const { backend, stored } = await conflicted('Conflict');
  const save = vi.spyOn(backend, 'saveWorkflow');
  useAppStore
    .getState()
    .updateActiveWorkflow({ ...stored.definition, name: 'Edited more' });
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(save).not.toHaveBeenCalled();
  expect(useAppStore.getState().workflows[0]?.name).toBe('Edited more');
  expect((await backend.getWorkflow(stored.id))?.name).toBe('Saved elsewhere');
});

it('opens the newer version of a conflicting workflow and can save again', async () => {
  const { backend, stored } = await conflicted('Reload');
  await useAppStore.getState().resolveSaveConflict(stored.id, 'reload');
  const opened = useAppStore.getState().workflows.find((w) => w.id === stored.id);
  expect(opened?.name).toBe('Saved elsewhere');
  expect(useAppStore.getState().workflowSaveStates[stored.id]).toBeUndefined();
  if (!opened) return;
  useAppStore
    .getState()
    .updateActiveWorkflow({ ...opened.definition, name: 'Edited after reload' });
  await useAppStore.getState().saveActiveWorkflow();
  expect((await backend.getWorkflow(stored.id))?.name).toBe('Edited after reload');
});

it('keeps conflicting edits as a separate workflow and leaves the newer one alone', async () => {
  const { backend, stored } = await conflicted('Copy');
  await useAppStore.getState().resolveSaveConflict(stored.id, 'copy');
  const { workflows, activeWorkflowId } = useAppStore.getState();
  const copy = workflows.find((w) => w.id !== stored.id);
  expect(copy?.name).toBe('Edited here (copy)');
  expect(copy?.definition.id).toBe(copy?.id);
  expect(activeWorkflowId).toBe(copy?.id);
  expect(workflows.find((w) => w.id === stored.id)?.name).toBe('Saved elsewhere');
  expect((await backend.getWorkflow(stored.id))?.name).toBe('Saved elsewhere');
  expect((await backend.getWorkflow(copy?.id ?? ''))?.name).toBe('Edited here (copy)');
});

it('keeps the edits of a conflicting workflow that was deleted elsewhere', async () => {
  const { backend, stored } = await conflicted('Deleted elsewhere');
  await backend.deleteWorkflow(stored.id);
  await useAppStore.getState().resolveSaveConflict(stored.id, 'copy');
  expect(useAppStore.getState().workflows.map((w) => w.name)).toEqual([
    'Edited here (copy)',
  ]);
});

it('keeps edits that arrive while the separate copy is being saved', async () => {
  const { backend, stored } = await conflicted('Late edits');
  const list = backend.listWorkflows.bind(backend);
  const save = vi.spyOn(backend, 'saveWorkflow');
  vi.spyOn(backend, 'listWorkflows').mockImplementationOnce(async () => {
    const workflows = await list();
    useAppStore
      .getState()
      .updateActiveWorkflow({ ...stored.definition, name: 'Typed meanwhile' });
    return workflows;
  });
  const { resolveSaveConflict } = useAppStore.getState();
  // A second click changes nothing.
  await Promise.all([
    resolveSaveConflict(stored.id, 'copy'),
    resolveSaveConflict(stored.id, 'reload'),
  ]);
  const names = await savedNames(backend);
  expect(names).toEqual(['Saved elsewhere', 'Typed meanwhile (copy)']);
  expect(useAppStore.getState().workflows.map((w) => w.name)).toEqual(
    expect.arrayContaining(names),
  );
  expect(save.mock.calls.every((call) => call[2] === stored.id)).toBe(true);
});

it('does not send a save again while its conflict waits for a choice', async () => {
  const { backend, stored } = await conflicted('Waiting');
  const save = vi.spyOn(backend, 'saveWorkflow');
  await expect(useAppStore.getState().saveActiveWorkflow()).rejects.toThrow('newer');
  expect(save).not.toHaveBeenCalled();
  expect(useAppStore.getState().workflowSaveStates[stored.id]?.conflict).toBe(true);
});

it('does not save an older document over a version the list already shows', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Opened'));
  const newer = await backend.saveWorkflow({
    ...stored.definition,
    name: 'Saved elsewhere',
  });
  useAppStore.setState({
    workflows: [newer],
    activeWorkflowId: stored.id,
    overlayRunId: null,
    workflowSaveStates: {},
    uiNotices: [],
  });
  const { saveActiveWorkflow, resolveSaveConflict } = useAppStore.getState();
  const edited = { ...stored.definition, name: 'Edited as JSON' };
  await expect(saveActiveWorkflow(edited, stored.updatedAt)).rejects.toThrow('newer');
  expect((await backend.getWorkflow(stored.id))?.name).toBe('Saved elsewhere');
  expect(useAppStore.getState().workflowSaveStates[stored.id]?.conflict).toBe(true);
  await resolveSaveConflict(stored.id, 'copy');
  const names = await savedNames(backend);
  expect(names).toEqual(['Edited as JSON (copy)', 'Saved elsewhere']);
});

it('knows its own saves from those of someone else', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Opened'));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    overlayRunId: null,
    workflowSaveStates: {},
    uiNotices: [],
  });
  const { saveActiveWorkflow } = useAppStore.getState();
  const named = (name: string): Workflow => ({ ...stored.definition, name });
  // The draft was still being saved when its JSON was opened.
  await saveActiveWorkflow(named('Draft'));
  await saveActiveWorkflow(named('First JSON'), stored.updatedAt);
  await saveActiveWorkflow(named('Second JSON'), stored.updatedAt);
  expect((await backend.getWorkflow(stored.id))?.name).toBe('Second JSON');
  const newer = await backend.saveWorkflow(named('Saved elsewhere'));
  useAppStore.setState({ workflows: [newer] });
  await saveActiveWorkflow(named('On top of it'));
  await expect(saveActiveWorkflow(named('Third JSON'), stored.updatedAt)).rejects.toThrow(
    'newer',
  );
});

it('continues with the same copy when keeping both versions failed halfway', async () => {
  const { backend, stored } = await conflicted('Halfway');
  vi.spyOn(backend, 'listWorkflows').mockRejectedValueOnce(new Error('offline'));
  const { resolveSaveConflict } = useAppStore.getState();
  await expect(resolveSaveConflict(stored.id, 'copy')).rejects.toThrow('offline');
  expect(useAppStore.getState().workflowSaveStates[stored.id]?.conflict).toBe(true);
  await resolveSaveConflict(stored.id, 'copy');
  expect(await savedNames(backend)).toEqual(['Edited here (copy)', 'Saved elsewhere']);
});

it('never writes over a copy that someone has edited since', async () => {
  for (const change of ['elsewhere', 'answer lost', 'unsaved here'] as const) {
    const { backend, stored } = await conflicted('Halfway');
    const { resolveSaveConflict } = useAppStore.getState();
    const save = backend.saveWorkflow.bind(backend);
    if (change === 'answer lost')
      vi.spyOn(backend, 'saveWorkflow').mockImplementationOnce(async (...args) => {
        await save(...args);
        throw new Error('offline');
      });
    else vi.spyOn(backend, 'listWorkflows').mockRejectedValueOnce(new Error('offline'));
    await expect(resolveSaveConflict(stored.id, 'copy')).rejects.toThrow('offline');
    const first = (await backend.listWorkflows()).find(
      (w) => w.name === 'Edited here (copy)',
    );
    if (first === undefined) throw new Error('no copy');
    const edited = { ...first.definition, name: 'Edited copy' };
    if (change === 'unsaved here')
      useAppStore.setState((state) => ({
        workflows: [
          { ...first, name: edited.name, definition: edited },
          ...state.workflows,
        ],
        workflowSaveStates: {
          ...state.workflowSaveStates,
          [first.id]: { status: 'saving', error: null },
        },
      }));
    else await save({ ...edited });
    await resolveSaveConflict(stored.id, 'copy');
    const { workflows } = useAppStore.getState();
    expect(new Set(workflows.map((w) => w.id)).size).toBe(workflows.length);
    if (change === 'unsaved here')
      expect(workflows.find((w) => w.id === first.id)?.name).toBe('Edited copy');
    else expect(await savedNames(backend)).toContain('Edited copy');
    expect(await savedNames(backend)).toContain('Edited here (copy)');
  }
});

it('lists a copy once when a refresh already showed it', async () => {
  const { backend, stored } = await conflicted('Halfway');
  vi.spyOn(backend, 'listWorkflows').mockRejectedValueOnce(new Error('offline'));
  const { resolveSaveConflict } = useAppStore.getState();
  await expect(resolveSaveConflict(stored.id, 'copy')).rejects.toThrow('offline');
  const listed = (await backend.listWorkflows()).filter(
    (w) => w.name === 'Edited here (copy)',
  );
  expect(listed).toHaveLength(1);
  useAppStore.setState((state) => ({
    workflows: [...listed, ...state.workflows],
  }));
  await resolveSaveConflict(stored.id, 'copy');
  expect(useAppStore.getState().workflows.map((w) => w.name)).toEqual([
    'Edited here (copy)',
    'Saved elsewhere',
  ]);
});

it('waits for the latest check of command-line tools', async () => {
  const backend = __setMockBackendForTests();
  const answers: (() => void)[] = [];
  vi.spyOn(backend, 'detectTools').mockImplementation(
    () =>
      new Promise((resolve) => {
        answers.push(() => {
          resolve([]);
        });
      }),
  );
  useAppStore.setState({ tools: [], toolsChecked: false });
  const { refreshTools } = useAppStore.getState();
  const first = refreshTools();
  const second = refreshTools();
  answers[0]?.();
  await first;
  expect(useAppStore.getState().toolsChecked).toBe(false);
  answers[1]?.();
  await second;
  expect(useAppStore.getState().toolsChecked).toBe(true);
});

it('ends the first wait for command-line tools even when the check fails', async () => {
  const backend = __setMockBackendForTests();
  vi.spyOn(backend, 'detectTools').mockRejectedValue(new Error('no shell'));
  useAppStore.setState({ tools: [], toolsChecked: false });
  await expect(useAppStore.getState().refreshTools()).rejects.toThrow('no shell');
  expect(useAppStore.getState().toolsChecked).toBe(true);
});

it('opens the workspace without waiting for command-line checks', async () => {
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Opens at once'));
  let detected: (
    tools: Awaited<ReturnType<typeof backend.detectTools>>,
  ) => void = () => {};
  const tools = await backend.detectTools();
  vi.spyOn(backend, 'detectTools').mockReturnValue(
    new Promise((resolve) => {
      detected = resolve;
    }),
  );
  vi.spyOn(backend, 'githubState').mockReturnValue(new Promise(() => {}));
  useAppStore.setState({ workflows: [], tools: [], mcpServers: [], githubState: null });
  await useAppStore.getState().refreshAll();
  expect(useAppStore.getState().loading).toBe(false);
  expect(useAppStore.getState().workflows.map((w) => w.id)).toContain(stored.id);
  expect(useAppStore.getState().tools).toEqual([]);
  detected(tools);
  await vi.waitFor(() => expect(useAppStore.getState().tools).toEqual(tools));
});

it('does not take its own save for a conflict after an undo during validation', async () => {
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Before'));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    overlayRunId: null,
    undoSteps: {},
    workflowSaveStates: {},
  });
  let finish: (value: ValidationIssue[]) => void = () => {};
  vi.spyOn(backend, 'validateWorkflow').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const store = useAppStore.getState();
  store.updateActiveWorkflow({ ...stored.definition, name: 'Edited' });
  const saving = store.saveActiveWorkflow();
  await vi.waitFor(async () =>
    expect((await backend.getWorkflow(stored.id))?.name).toBe('Edited'),
  );
  await vi.waitFor(() =>
    expect(useAppStore.getState().workflows[0]?.updatedAt).not.toBe(stored.updatedAt),
  );
  store.undoWorkflow();
  finish([]);
  await saving;
  await store.saveActiveWorkflow();
  expect(useAppStore.getState().workflowSaveStates[stored.id]?.status).toBe('saved');
  expect((await backend.getWorkflow(stored.id))?.name).toBe('Before');
});

it('replaces a workflow only after the edits before it are saved', async () => {
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Saved'));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    overlayRunId: null,
    undoSteps: {},
    workflowSaveStates: {},
  });
  const save = vi.spyOn(backend, 'saveWorkflow');
  save.mockRejectedValueOnce(new Error('Disk busy'));
  const store = useAppStore.getState();
  store.updateActiveWorkflow({ ...stored.definition, name: 'Draft' });
  await expect(store.saveActiveWorkflow()).rejects.toThrow('Disk busy');
  const earlier = { ...stored.definition, name: 'Earlier version' };
  save.mockRejectedValueOnce(new Error('Disk busy'));
  await expect(
    store.saveActiveWorkflow(earlier, stored.updatedAt, 'restore'),
  ).rejects.toThrow('Disk busy');
  expect(useAppStore.getState().workflows[0]?.name).toBe('Draft');
  expect(await saveOpenEdits()).toEqual([]);
  expect((await backend.getWorkflow(stored.id))?.name).toBe('Draft');

  // With the draft saved, it is the version that the restore keeps.
  const now = useAppStore.getState().workflows[0]?.updatedAt;
  await store.saveActiveWorkflow(earlier, now, 'restore');
  expect((await backend.getWorkflow(stored.id))?.name).toBe('Earlier version');
  const versions = await backend.listWorkflowVersions(stored.id);
  const kept = await backend.getWorkflowVersion(stored.id, versions[0]?.id ?? -1);
  expect(kept?.definition.name).toBe('Draft');
});

it('names the workflows whose edits could not be saved', async () => {
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Kept'));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    overlayRunId: null,
    workflowSaveStates: {},
  });
  expect(await saveOpenEdits()).toEqual([]);
  vi.spyOn(backend, 'saveWorkflow').mockRejectedValue(new Error('Disk busy'));
  useAppStore
    .getState()
    .updateActiveWorkflow({ ...stored.definition, name: 'Not saved' });
  expect(await saveOpenEdits()).toEqual(['Not saved']);
});

it('keeps the notification and background choices when reading them fails', async () => {
  const backend = __setMockBackendForTests();
  const prefs = await backend.getNotificationPrefs();
  await backend.setNotificationPrefs({ ...prefs, onFailure: false });
  await backend.setSetting('background.mode', '1');
  await useAppStore.getState().refreshAutomations();
  vi.spyOn(backend, 'getNotificationPrefs').mockRejectedValue(new Error('busy'));
  vi.spyOn(backend, 'getSetting').mockRejectedValue(new Error('busy'));
  await useAppStore.getState().refreshAutomations();
  expect(useAppStore.getState().notificationPrefs?.onFailure).toBe(false);
  expect(useAppStore.getState().backgroundMode).toBe(true);
});

it('lets an approval show what goes out from the moment that a step sends it', async () => {
  const backend = __setMockBackendForTests();
  const at = { x: 0, y: 0 };
  const wf: Workflow = {
    ...createEmptyWorkflow('Comment'),
    nodes: [
      { id: 'ok', type: 'approval', position: at, config: {} },
      { id: 'post', type: 'github', position: at, config: {} },
    ],
    edges: [{ id: 'e', source: 'ok', target: 'post' }],
  };
  const stored = await backend.saveWorkflow(wf);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: wf.id,
    overlayRunId: null,
    validation: [],
  });
  const edit = (change: (node: Workflow['nodes'][number]) => object): unknown => {
    const now = useAppStore.getState().workflows[0]!.definition;
    useAppStore.getState().updateActiveWorkflow({
      ...now,
      nodes: now.nodes.map((node) => ({
        ...node,
        config: { ...node.config, ...change(node) },
      })),
    });
    return useAppStore.getState().workflows[0]!.definition.nodes[0]?.config.exact;
  };
  const sends = (node: { id: string }): object =>
    node.id === 'post'
      ? { githubOp: { op: 'postComment', number: 1, body: 'Done' } }
      : {};
  expect(edit(() => ({}))).toBeUndefined();
  expect(edit(sends)).toBe(true);
  // Switched off by hand it stays off, whatever is changed later: also when the
  // step that sends is taken away and connected again.
  expect(edit((node) => (node.id === 'ok' ? { exact: false } : {}))).toBe(false);
  const connect = (edges: Workflow['edges']): unknown => {
    const now = useAppStore.getState().workflows[0]!.definition;
    useAppStore.getState().updateActiveWorkflow({ ...now, edges });
    return useAppStore.getState().workflows[0]!.definition.nodes[0]?.config.exact;
  };
  expect(connect([])).toBe(false);
  expect(connect(wf.edges)).toBe(false);
});

const approvalBefore = (config: object): Workflow => ({
  ...createEmptyWorkflow('Tickets'),
  nodes: [
    { id: 'ok', type: 'approval', position: { x: 0, y: 0 }, config: {} },
    { id: 'jira', type: 'mcp', position: { x: 0, y: 0 }, config },
  ],
  edges: [{ id: 'e', source: 'ok', target: 'jira' }],
});

it('lets an approval show it when a step that read starts to change something', async () => {
  const backend = __setMockBackendForTests();
  const reads = { mcpServerId: 'jira', mcpTool: 'jira_get_issue' };
  const stored = await backend.saveWorkflow(approvalBefore(reads));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    overlayRunId: null,
    validation: [],
  });
  const now = (): Workflow => useAppStore.getState().workflows[0]!.definition;
  const use = (mcpTool: string): void =>
    useAppStore.getState().updateActiveWorkflow({
      ...now(),
      nodes: now().nodes.map((node) =>
        node.id === 'jira' ? { ...node, config: { ...reads, mcpTool } } : node,
      ),
    });
  use('jira_search');
  expect(now().nodes[0]?.config.exact).toBeUndefined();
  use('jira_create_issue');
  expect(now().nodes[0]?.config.exact).toBe(true);
});

it('says how the last save went, and never that an older draft is saved', async () => {
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Letters'));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    overlayRunId: null,
    validation: [],
    uiNotices: [],
    workflowSaveStates: {},
  });
  const said = (): unknown[] =>
    useAppStore.getState().uiNotices.map(({ content }) => content);
  const save = (name: string): Promise<unknown> => {
    const now = useAppStore.getState().workflows[0]!.definition;
    return useAppStore.getState().saveActiveWorkflow({ ...now, name });
  };
  // Both happen while a window is open, where “Saved” waits.
  const close = openWindow(document.createElement('div'));
  await save('Two');
  expect(said()).toEqual(['Saved']);
  const fail = vi.spyOn(backend, 'saveWorkflow').mockRejectedValue(new Error('no room'));
  const failing = save('Three');
  // The draft is another one from now on.
  expect(said()).toEqual([]);
  await expect(failing).rejects.toThrow('no room');
  expect(said()).toEqual(['Save failed: no room']);
  fail.mockRestore();
  await save('Four');
  expect(said()).toEqual(['Saved']);
  close();
  vi.spyOn(backend, 'saveWorkflow').mockRejectedValue(new Error('no room'));
  await expect(save('Five')).rejects.toThrow('no room');
  expect(said()).toEqual(['Save failed: no room']);
  vi.restoreAllMocks();
});

it('brings an earlier version back as it was, and Undo takes it back', async () => {
  const backend = __setMockBackendForTests();
  // Saved before approvals could show what goes out.
  const old = approvalBefore({ mcpServerId: 'jira', mcpTool: 'jira_create_issue' });
  const later = { ...old, nodes: old.nodes.slice(0, 1), edges: [] };
  const stored = await backend.saveWorkflow(later);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    overlayRunId: null,
    validation: [],
    undoSteps: {},
  });
  const now = (): Workflow => useAppStore.getState().workflows[0]!.definition;
  await useAppStore.getState().saveActiveWorkflow(old, stored.updatedAt, 'restore');
  expect(now().nodes).toEqual(old.nodes);
  expect((await backend.getWorkflow(old.id))?.definition.nodes).toEqual(old.nodes);
  // The next change is one of the person, and switches nothing on either.
  useAppStore.getState().updateActiveWorkflow({ ...now(), name: 'Other tickets' });
  expect(now().nodes[0]?.config.exact).toBeUndefined();
  useAppStore.getState().undoWorkflow();
  useAppStore.getState().undoWorkflow();
  expect(now().nodes).toEqual(later.nodes);
});

it('keeps local automations after a failed read and waits for confirmed times', async () => {
  const backend = __setMockBackendForTests();
  useAppStore.setState({
    pairedConnection: null,
    schedules: [
      {
        id: 's',
        workflowId: 'one',
        name: 'At noon',
        timezone: 'utc',
        trusted: false,
        missedPolicy: 'skip',
        enabled: true,
        kind: { kind: 'daily', hour: 12, minute: 0 },
      },
    ],
    watchers: [
      {
        id: 'w',
        workflowId: 'one',
        name: 'Files',
        kind: 'folderChanged',
        repoDir: '/folder',
        enabled: false,
        checkIntervalSecs: 120,
      },
    ],
  });
  vi.spyOn(backend, 'listSchedules').mockRejectedValueOnce(new Error('busy'));
  vi.spyOn(backend, 'listWatchers').mockRejectedValueOnce(new Error('busy'));
  await useAppStore.getState().refreshAutomations();
  expect(useAppStore.getState().schedules[0]?.id).toBe('s');
  expect(useAppStore.getState().watchers[0]?.id).toBe('w');
  expect(useAppStore.getState().automationsCurrent).toBe(false);
  await useAppStore.getState().refreshAutomations();
  expect(useAppStore.getState().schedules).toHaveLength(0);
  expect(useAppStore.getState().watchers).toHaveLength(0);
  expect(useAppStore.getState().automationsCurrent).toBe(true);
});
