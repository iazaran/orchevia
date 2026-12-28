import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProfile } from '../lib/agents';
import { __setMockBackendForTests } from '../lib/backend';
import {
  createEmptyWorkflow,
  type StoredNodeResult,
  type StoredRun,
  type StoredWorkflow,
  type Workflow,
} from '../lib/workflow';
import type { Again } from '../lib/run-controls';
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
  const saved = await backend.getWorkflow(stored.id);
  expect(goOn).toHaveBeenCalledWith(run.id, true, expect.any(String), saved?.updatedAt);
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

it('offers to choose another AI for the next time', async () => {
  const writer = { ...createDefaultProfile('claude'), id: 'writer', name: 'Writer' };
  useAppStore.setState({ profiles: [writer] });
  const workflow = structuredClone(stored.definition);
  const step = workflow.nodes.find((n) => n.id === 'fetch');
  if (step === undefined) throw new Error('fixture');
  Object.assign(step, { type: 'agent', config: { agentProfileId: 'writer' } });
  const noAnswer = { why: 'planLimit' };
  show({ structuredJson: JSON.stringify({ noAnswer }) }, workflow);
  expect(screen.getByText(/under “If it does not answer, ask”/)).toBeInTheDocument();
  await userEvent.click(button('Choose an AI for such a case'));
  expect(useAppStore.getState().view).toBe('agents');
});

it('offers no repair for a cause outside of the workflow', () => {
  show({ stderr: 'write: No space left on device' });
  expect(screen.queryByRole('button', { name: 'Suggest a repair' })).toBeNull();
  expect(button('Go on from this step')).toHaveClass('btn-primary');
});

it('goes on with a workflow that was changed since, or without the changes', async () => {
  const goOn = vi.spyOn(backend, 'goOnWithRun').mockResolvedValue({ runId: 'next' });
  const now = structuredClone(stored.definition);
  const step = now.nodes[1];
  if (!step) throw new Error('fixture');
  step.config = { executable: 'new-prices' };
  const saved = await backend.saveWorkflow(now);
  useAppStore.setState({ workflows: [saved] });
  show({ stderr: 'Command timed out after 600s and was killed.' });
  // The change was made for a reason: no other one is put on top of it.
  expect(screen.queryByRole('button', { name: /^Give it/ })).toBeNull();
  await userEvent.click(button('Go on with the changed workflow'));
  await userEvent.click(button('Go on without the changes'));
  expect(goOn.mock.calls.map(([, changed, , version]) => [changed, version])).toEqual([
    [true, saved.updatedAt],
    [false, undefined],
  ]);
});

const named = (...names: string[]): Again[] => names.map((name) => ({ id: name, name }));

it('names every step that is done again, also those with the same name', async () => {
  const steps = [
    ...named('One', 'Two', 'Three', 'Four', 'Five', 'Six'),
    { id: 'list[1]/send', name: 'Send' },
    { id: 'list[2]/send', name: 'Send' },
  ];
  const ways = vi.spyOn(backend, 'waysOn').mockResolvedValue({ again: steps });
  const goOn = vi.spyOn(backend, 'goOnWithRun');
  show();
  expect(
    await screen.findByText(/“Five” and 2 others are done again/),
  ).toBeInTheDocument();
  await userEvent.click(screen.getByText('Show all 8'));
  expect(screen.getAllByText('Send')).toHaveLength(2);
  // Another step with a name that was told is still another one.
  ways.mockResolvedValue({
    again: [...steps, { id: 'list[3]/send', name: 'Send' }],
  });
  await userEvent.click(button('Go on from this step'));
  expect(await screen.findByText(/Other steps are done again now/)).toBeVisible();
  expect(goOn).not.toHaveBeenCalled();
});

it('tells which finished steps are done again', async () => {
  vi.spyOn(backend, 'waysOn').mockResolvedValue({
    again: named('Write the list'),
    changed: named('Read the page', 'Send it'),
  });
  show();
  expect(
    await screen.findByText(
      /With the changed workflow, “Read the page” and “Send it” are/,
    ),
  ).toHaveTextContent('What they already sent or published goes out once more.');
  expect(
    screen.getByText(/Without the changes, “Write the list” is done again/),
  ).toBeVisible();
  expect(screen.queryByText(/are not done again/)).toBeNull();
});

it('asks for the same run again when the answer was lost', async () => {
  const goOn = vi.spyOn(backend, 'goOnWithRun');
  goOn.mockRejectedValueOnce(new Error('The connection was lost.'));
  goOn.mockResolvedValue({ runId: 'next' });
  show();
  await userEvent.click(button('Go on from this step'));
  expect(await screen.findByRole('alert')).toHaveTextContent('The connection was lost.');
  await userEvent.click(button('Go on from this step'));
  await waitFor(() => expect(onStarted).toHaveBeenCalledWith('next'));
  await userEvent.click(button('Go on from this step'));
  await waitFor(() => expect(goOn).toHaveBeenCalledTimes(3));
  const requests = goOn.mock.calls.map(([, , request]) => request);
  expect(requests[1]).toBe(requests[0]);
  // It is there now, so this is another one.
  expect(requests[2]).not.toBe(requests[0]);
});

it('asks only an AI for a repair that can be held to reading', () => {
  useAppStore.setState({ profiles: [createDefaultProfile('gemini')] });
  show({ error: 'Command exited with status 2.' });
  expect(screen.queryByRole('button', { name: 'Suggest a repair' })).toBeNull();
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

it('waits until it is known what is done again', async () => {
  const ways = vi.spyOn(backend, 'waysOn');
  ways.mockRejectedValueOnce(new Error('The list could not be read.'));
  const goOn = vi.spyOn(backend, 'goOnWithRun').mockResolvedValue({ runId: 'next' });
  show();
  expect(button('Go on from this step')).toBeDisabled();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The list could not be read.',
  );
  expect(button('Go on from this step')).toBeDisabled();
  await userEvent.click(button('Try again'));
  await waitFor(() => expect(button('Go on from this step')).toBeEnabled());

  // Someone put files back in the meantime: the person reads that first.
  ways.mockResolvedValue({ again: named('Write the list') });
  await userEvent.click(button('Go on from this step'));
  expect(await screen.findByText(/“Write the list” is done again/)).toBeVisible();
  expect(goOn).not.toHaveBeenCalled();
  await userEvent.click(button('Go on from this step'));
  await waitFor(() => expect(onStarted).toHaveBeenCalledWith('next'));
});

it('changes only the version of the workflow that is on screen', async () => {
  show({ stderr: 'Command timed out after 600s and was killed.' });
  const fix = await screen.findByRole('button', { name: /^Give it/ });
  await waitFor(() => expect(fix).toBeEnabled());
  await backend.saveWorkflow({ ...stored.definition, name: 'Other' });
  await userEvent.click(fix);
  expect(await screen.findByRole('alert')).toHaveTextContent(/changed in the meantime/);
  expect(onStarted).not.toHaveBeenCalled();
});

it('lets a person go on with other words when a check stopped the AI', async () => {
  const goOn = vi.spyOn(backend, 'goOnWithWords').mockResolvedValue({ runId: run.id });
  show({
    stdout: 'You get 20% off.',
    error: 'Your check “No discounts.” stopped it.',
    structuredJson: JSON.stringify({
      checks: { kept: [], told: [], broken: [{ says: 'No discounts.', why: '20% off' }] },
    }),
  });
  expect(screen.getByRole('heading')).toHaveTextContent(
    'A check of yours stopped the answer of the AI.',
  );
  // As it is, it is allowed once.
  expect(button('Allow it this time')).toBeEnabled();
  await waitFor(() => expect(button('Ask the AI again')).toBeEnabled());
  const words = screen.getByRole('textbox', { name: /The answer of the AI/ });
  await userEvent.clear(words);
  await userEvent.type(words, 'Thank you.');
  await userEvent.click(button('Go on with my words'));
  await waitFor(() => expect(onStarted).toHaveBeenCalledOnce());
  expect(goOn).toHaveBeenCalledWith(run.id, 'fetch', 'Thank you.', expect.any(String));
});

it('keeps the words of a person when they look at something else first', async () => {
  vi.spyOn(backend, 'goOnWithWords').mockResolvedValue({ runId: run.id });
  const stopped = {
    stdout: 'You get 20% off.',
    structuredJson: JSON.stringify({
      checks: { kept: [], told: [], broken: [{ says: 'No discounts.', why: '20% off' }] },
    }),
  };
  const words = (): HTMLElement =>
    screen.getByRole('textbox', { name: /The answer of the AI/ });
  show(stopped);
  await userEvent.clear(words());
  await userEvent.type(words(), 'Thank you.');
  cleanup();
  show(stopped);
  expect(words()).toHaveValue('Thank you.');
  await userEvent.click(button('Go on with my words'));
  await waitFor(() => expect(onStarted).toHaveBeenCalledOnce());
  cleanup();
  show(stopped);
  expect(words()).toHaveValue('You get 20% off.');
});
