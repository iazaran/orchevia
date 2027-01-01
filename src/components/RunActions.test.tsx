import { beforeEach, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { __setMockBackendForTests, getBackend } from '../lib/backend';
import type { RunStatus, Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { ConfirmHost } from './ConfirmDialog';
import { RunsView } from './RunsView';

const greet: Workflow = {
  id: '',
  name: 'Greet a guest',
  inputs: [{ name: 'guest', label: 'Guest', type: 'text', required: true }],
  nodes: [
    { id: 'start', type: 'start', position: { x: 0, y: 0 }, config: {} },
    {
      id: 'ask',
      type: 'approval',
      label: 'Is the greeting right?',
      position: { x: 0, y: 1 },
      config: { message: 'Say yes or no.' },
    },
    { id: 'end', type: 'end', position: { x: 0, y: 2 }, config: {} },
  ],
  edges: [
    { id: 'a', source: 'start', target: 'ask', condition: 'onSuccess' },
    { id: 'b', source: 'ask', target: 'end', condition: 'onSuccess' },
  ],
  settings: {},
} as unknown as Workflow;

const sync = async (): Promise<void> => {
  const store = useAppStore.getState();
  await store.refreshWorkflows();
  await store.refreshRuns();
};
const status = async (runId: string): Promise<RunStatus | undefined> =>
  (await getBackend().getRun(runId))?.status;

/** A run that waits for a yes, open on the page. */
async function openRun(): Promise<string> {
  const { id } = await getBackend().saveWorkflow(greet);
  const { runId } = await getBackend().runWorkflow(id, { guest: 'Noor' });
  await waitFor(async () => expect(await status(runId)).toBe('paused'));
  await sync();
  await useAppStore.getState().selectRun(runId);
  render(
    <>
      <RunsView />
      <ConfirmHost />
    </>,
  );
  return runId;
}

beforeEach(() => {
  localStorage.clear();
  __setMockBackendForTests();
  vi.unstubAllGlobals();
  useAppStore.setState({
    view: 'runs',
    runs: [],
    workflows: [],
    activeRunId: null,
    runResults: {},
    runResultStatus: {},
  });
});

const before = (first: Element, second: Element): boolean =>
  (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

it('asks first while a run waits, and tells about the run below', async () => {
  const user = userEvent.setup();
  const runId = await openRun();
  const title = await screen.findByRole('heading', { name: 'Is the greeting right?' });
  const yes = screen.getByRole('button', { name: 'Approve & continue' });
  const facts = screen.getByText('Run ID');
  expect(before(title, yes)).toBe(true);
  expect(before(yes, facts)).toBe(true);

  // The note is there for who wants it, and it goes with the answer.
  const note = screen.getByLabelText(/^Note/);
  expect(note.closest('details')).not.toHaveAttribute('open');
  await user.click(screen.getByText('Add a note'));
  await user.type(note, 'Nice');
  await user.click(yes);
  await waitFor(async () => expect(await status(runId)).toBe('succeeded'));
  // Once it is answered, the run comes first again.
  await sync();
  await useAppStore.getState().selectRun(runId);
  const again = await screen.findByRole('button', { name: 'Run again' });
  expect(before(screen.getByText('Run ID'), again)).toBe(true);
});

it('runs a finished workflow again with the last answers, after a look at them', async () => {
  const user = userEvent.setup();
  const first = await openRun();
  expect(screen.queryByRole('button', { name: 'Run again' })).toBeNull();
  await user.click(await screen.findByRole('button', { name: 'Approve & continue' }));
  await waitFor(async () => expect(await status(first)).toBe('succeeded'));
  await sync();
  await user.click(await screen.findByRole('button', { name: 'Run again' }));
  const dialog = await screen.findByRole('dialog', { name: /Greet a guest/ });
  expect(within(dialog).getByRole('textbox', { name: /^Guest/ })).toHaveValue('Noor');
  expect(useAppStore.getState().runs).toHaveLength(1);
  await user.click(within(dialog).getByRole('button', { name: 'Start run' }));
  await waitFor(() => expect(useAppStore.getState().activeRunId).not.toBe(first));
  const second = await getBackend().getRun(useAppStore.getState().activeRunId ?? '');
  expect(second?.inputs).toEqual({ guest: 'Noor' });
});

it('opens the workflow of a finished run to change it', async () => {
  const user = userEvent.setup();
  const runId = await openRun();
  expect(screen.queryByRole('button', { name: 'Change how it works' })).toBeNull();
  await user.click(await screen.findByRole('button', { name: 'Approve & continue' }));
  await waitFor(async () => expect(await status(runId)).toBe('succeeded'));
  await sync();
  await user.click(await screen.findByRole('button', { name: 'Change how it works' }));
  const store = useAppStore.getState();
  expect(store.view).toBe('workflows');
  expect(store.activeWorkflowId).toBe((await getBackend().getRun(runId))?.workflowId);
});

it('offers neither for a workflow that is not there any more', async () => {
  const user = userEvent.setup();
  const runId = await openRun();
  await user.click(await screen.findByRole('button', { name: 'Approve & continue' }));
  await waitFor(async () => expect(await status(runId)).toBe('succeeded'));
  await sync();
  await screen.findByRole('button', { name: 'Run again' });
  const run = await getBackend().getRun(runId);
  await getBackend().deleteWorkflow(run?.workflowId ?? '');
  await sync();
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Run again' })).toBeNull(),
  );
  expect(screen.queryByRole('button', { name: 'Change how it works' })).toBeNull();
});

it('says where to begin when there are no runs', async () => {
  const user = userEvent.setup();
  render(<RunsView />);
  expect(screen.queryByRole('button', { name: 'Open Workflows' })).toBeNull();
  await user.click(await screen.findByRole('button', { name: 'Do a task on Home' }));
  expect(useAppStore.getState().view).toBe('home');
});

it('keeps what concerns all runs in one menu on a phone', async () => {
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }));
  const user = userEvent.setup();
  await openRun();
  expect(screen.queryByRole('button', { name: 'Clear finished' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'More for all runs' }));
  expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
    'Refresh',
    'Sent and changed',
    'Usage & costs',
    'Clear finished',
  ]);
  await user.click(screen.getByRole('menuitem', { name: 'Usage & costs' }));
  expect(useAppStore.getState().view).toBe('usage');
});
