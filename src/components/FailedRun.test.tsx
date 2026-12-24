import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { __setMockBackendForTests } from '../lib/backend';
import {
  createEmptyWorkflow,
  type StoredNodeResult,
  type StoredRun,
  type StoredWorkflow,
  type Workflow,
} from '../lib/workflow';
import { useAppStore } from '../store';
import { FailedRun } from './FailedRun';

let backend: ReturnType<typeof __setMockBackendForTests>;
let stored: StoredWorkflow;
let run: StoredRun;
let row: StoredNodeResult;
const onStarted = vi.fn(async () => {});
const onChoose = vi.fn();

/** A run of start → fetch → end whose middle step failed. */
beforeEach(async () => {
  localStorage.clear();
  vi.clearAllMocks();
  backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Morning prices');
  const [start, end] = workflow.nodes;
  if (!start || !end) throw new Error('fixture');
  workflow.nodes = [
    start,
    {
      id: 'fetch',
      type: 'command',
      label: 'Get the prices',
      position: { x: 0, y: 0 },
      config: { executable: 'prices', timeoutSecs: 600 },
    },
    end,
  ];
  workflow.edges = [
    { id: 'a', source: start.id, target: 'fetch' },
    { id: 'b', source: 'fetch', target: end.id },
  ];
  stored = await backend.saveWorkflow(workflow);
  const { runId } = await backend.runWorkflow(
    workflow.id,
    {},
    { dryRun: true, fixtures: { fetch: [{ status: 'failed' }] } },
  );
  await vi.waitFor(async () =>
    expect((await backend.getRun(runId))?.status).toBe('failed'),
  );
  const [failed, result] = [
    await backend.getRun(runId),
    (await backend.getRunResults(runId)).find((r) => r.nodeId === 'fetch'),
  ];
  if (!failed || !result) throw new Error('fixture');
  run = failed;
  row = result;
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    workflowSaveStates: {},
    profiles: [],
    view: 'runs',
    pendingIntent: null,
  });
});

const show = (change: Partial<StoredNodeResult> = {}, workflow?: Workflow): void => {
  render(
    <FailedRun
      run={run}
      workflow={workflow ?? stored.definition}
      saved={useAppStore.getState().workflows[0]}
      ending={{ row: { ...row, ...change }, reason: undefined }}
      step={2}
      onStarted={onStarted}
      onChoose={onChoose}
    />,
  );
};
const button = (name: string): HTMLElement => screen.getByRole('button', { name });

it('solves a cause with one click: the workflow is changed and the run goes on', async () => {
  const goOn = vi.spyOn(backend, 'goOnWithRun');
  show({ stderr: 'Command timed out after 600s and was killed.' });
  expect(screen.getByRole('heading')).toHaveTextContent('The step ran out of time.');
  await userEvent.click(button('Give it 20 minutes and go on'));
  await waitFor(() => expect(onStarted).toHaveBeenCalledOnce());
  expect(goOn).toHaveBeenCalledWith(run.id, true, expect.any(String));
  const saved = await backend.getWorkflow(stored.id);
  expect(saved?.definition.nodes[1]?.config).toEqual({
    executable: 'prices',
    timeoutSecs: 1200,
  });
  expect(useAppStore.getState().workflows[0]?.updatedAt).toBe(saved?.updatedAt);
});

it('asks an AI for a repair of this run', async () => {
  show({ error: 'Command exited with status 2.' });
  await userEvent.click(button('Suggest a repair'));
  expect(useAppStore.getState()).toMatchObject({
    view: 'workflows',
    activeWorkflowId: stored.id,
    pendingIntent: { kind: 'repair', workflowId: stored.id, runId: run.id },
  });
});

it('offers no repair for a cause outside of the workflow', () => {
  show({ stderr: 'write: No space left on device' });
  expect(screen.queryByRole('button', { name: 'Suggest a repair' })).toBeNull();
  expect(button('Go on from this step')).toHaveClass('btn-primary');
});

it('goes on with a workflow that was changed since, or without the changes', async () => {
  const goOn = vi.spyOn(backend, 'goOnWithRun').mockResolvedValue({ runId: 'next' });
  const before = structuredClone(stored.definition);
  const step = before.nodes[1];
  if (!step) throw new Error('fixture');
  step.config = { executable: 'old-prices' };
  show({ stderr: 'Command timed out after 600s and was killed.' }, before);
  // The change was made for a reason: no other one is put on top of it.
  expect(screen.queryByRole('button', { name: /^Give it/ })).toBeNull();
  await userEvent.click(button('Go on with the changed workflow'));
  await userEvent.click(button('Go on without the changes'));
  expect(goOn.mock.calls.map(([, changed]) => changed)).toEqual([true, false]);
});

it('keeps the reason on screen when the run cannot go on', async () => {
  vi.spyOn(backend, 'goOnWithRun').mockRejectedValue(new Error('The key is missing.'));
  show();
  await userEvent.click(button('Go on from this step'));
  expect(await screen.findByRole('alert')).toHaveTextContent('The key is missing.');
  expect(onStarted).not.toHaveBeenCalled();
  await userEvent.click(button('Choose for each step…'));
  expect(onChoose).toHaveBeenCalledOnce();
});
