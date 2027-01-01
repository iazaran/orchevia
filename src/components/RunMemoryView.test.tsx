import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RunMemoryView } from './RunMemoryView';
import { RunMemoryChip } from './RememberRun';
import { RunMore } from './RunActions';
import { ConfirmHost } from './ConfirmDialog';
import { StartRunDialog } from './RunControls';
import { __setMockBackendForTests, type Backend } from '../lib/backend';
import { createDefaultProfile } from '../lib/agents';
import { CURRENT_SCHEMA_VERSION, type StoredRun, type Workflow } from '../lib/workflow';
import { useAppStore } from '../store';

const at = { x: 0, y: 0 };
const workflow: Workflow = {
  schemaVersion: CURRENT_SCHEMA_VERSION,
  id: 'wf-mem-ui',
  name: 'Ship a ticket',
  inputs: [{ name: 'epic', required: false }],
  nodes: [
    { id: 'start', type: 'start', position: at, config: {} },
    {
      id: 'cmd',
      type: 'command',
      position: at,
      label: 'Check',
      config: { executable: 'echo' },
    },
    { id: 'end', type: 'end', position: at, config: {} },
  ],
  edges: [
    { id: 'e0', source: 'start', target: 'cmd' },
    { id: 'e1', source: 'cmd', target: 'end' },
  ],
};

async function finishedRun(backend: Backend): Promise<StoredRun> {
  await backend.saveWorkflow(workflow);
  const { runId } = await backend.runWorkflow(workflow.id, {});
  await waitFor(
    async () => expect((await backend.getRun(runId))?.status).toBe('succeeded'),
    { timeout: 4000 },
  );
  const run = await backend.getRun(runId);
  if (run === null) throw new Error('run missing');
  return run;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Memory page', () => {
  it('explains memory, creates one and refuses a duplicate name', async () => {
    localStorage.clear();
    __setMockBackendForTests();
    useAppStore.setState({ profiles: [] });
    const user = userEvent.setup();
    render(<RunMemoryView />);
    expect(await screen.findByText('No memories yet')).toBeInTheDocument();
    expect(screen.getByText('Continue work across runs')).toBeInTheDocument();
    await user.click(
      screen.getAllByRole('button', { name: '+ New memory' })[0] as HTMLElement,
    );
    await user.type(screen.getByLabelText('Name'), 'Epic PAY-120{Enter}');
    expect(
      await screen.findByRole('heading', { name: 'Epic PAY-120' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Created 'Epic PAY-120'/)).toBeInTheDocument();
    await user.click(
      screen.getAllByRole('button', { name: '+ New memory' })[0] as HTMLElement,
    );
    await user.type(
      screen.getAllByLabelText('Name').at(-1) as HTMLElement,
      'epic pay-120',
    );
    await user.click(screen.getByRole('button', { name: 'Create memory' }));
    expect(
      await screen.findByText("A memory named 'Epic PAY-120' already exists."),
    ).toBeInTheDocument();
  });

  it('shows runs and the preview, saves edits and deletes notes after confirming', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    const profile = await backend.saveAgentProfile({
      ...createDefaultProfile('claude'),
      name: 'Summarizer',
    });
    useAppStore.setState({ profiles: [profile] });
    const run = await finishedRun(backend);
    const { memory } = await backend.rememberRun(run.id, 'Release notes');
    const user = userEvent.setup();
    render(
      <>
        <RunMemoryView />
        <ConfirmHost />
      </>,
    );
    expect(
      await screen.findByRole('heading', { name: 'Release notes' }),
    ).toBeInTheDocument();
    const runs = screen.getByRole('heading', { name: 'Runs (1)' })
      .parentElement as HTMLElement;
    expect(within(runs).getByText('Ship a ticket')).toBeInTheDocument();
    expect(screen.getByText(/What the next run reads/)).toBeInTheDocument();
    // Edit the summary and choose a summarizer, then save.
    await user.type(screen.getByLabelText('Summary'), 'Goal: weekly notes.');
    await user.selectOptions(
      screen.getByLabelText('Summarize older runs with'),
      profile.id,
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () =>
      expect((await backend.getMemory(memory.id))?.memory).toMatchObject({
        summary: 'Goal: weekly notes.',
        summarizerProfileId: profile.id,
      }),
    );
    // Folding needs more than the two newest runs.
    expect(screen.getByRole('button', { name: 'Fold older runs in now' })).toBeDisabled();
    // Deleting a run's notes asks first.
    await user.click(screen.getByRole('button', { name: 'Delete this run’s notes' }));
    await user.click(await screen.findByRole('button', { name: 'Delete notes' }));
    await waitFor(async () =>
      expect((await backend.getMemory(memory.id))?.entries).toEqual([]),
    );
    expect(
      await screen.findByText(/No runs yet\. A run that continues/),
    ).toBeInTheDocument();
  });
});

describe('Memory page edits', () => {
  it('keeps unsaved edits when a run’s notes are deleted', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    useAppStore.setState({ profiles: [] });
    const run = await finishedRun(backend);
    const { memory } = await backend.rememberRun(run.id, 'Keep edits');
    const user = userEvent.setup();
    render(
      <>
        <RunMemoryView />
        <ConfirmHost />
      </>,
    );
    expect(
      await screen.findByRole('heading', { name: 'Keep edits' }),
    ).toBeInTheDocument();
    await user.type(screen.getByLabelText('Summary'), 'Typed, not saved.');
    await user.click(screen.getByRole('button', { name: 'Delete this run’s notes' }));
    await user.click(await screen.findByRole('button', { name: 'Delete notes' }));
    await waitFor(async () =>
      expect((await backend.getMemory(memory.id))?.entries).toEqual([]),
    );
    expect(
      await screen.findByText(/No runs yet\. A run that continues/),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Summary')).toHaveValue('Typed, not saved.');
  });

  it('keeps unsaved edits when you leave the page and come back', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    useAppStore.setState({ profiles: [], pendingMemoryId: null });
    const run = await finishedRun(backend);
    await backend.rememberRun(run.id, 'Come back');
    const user = userEvent.setup();
    const first = render(<RunMemoryView />);
    await screen.findByRole('heading', { name: 'Come back' });
    await user.type(screen.getByLabelText('Summary'), 'Half written.');
    first.unmount();
    render(<RunMemoryView />);
    await screen.findByRole('heading', { name: 'Come back' });
    await waitFor(() =>
      expect(screen.getByLabelText('Summary')).toHaveValue('Half written.'),
    );
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('asks before + New memory drops unsaved edits', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    useAppStore.setState({ profiles: [], pendingMemoryId: null });
    const run = await finishedRun(backend);
    await backend.rememberRun(run.id, 'Ask first');
    const user = userEvent.setup();
    render(
      <>
        <RunMemoryView />
        <ConfirmHost />
      </>,
    );
    await screen.findByRole('heading', { name: 'Ask first' });
    await user.type(screen.getByLabelText('Summary'), 'Unsaved.');
    await user.click(
      screen.getAllByRole('button', { name: '+ New memory' })[0] as HTMLElement,
    );
    expect(
      await screen.findByRole('alertdialog', { name: 'Discard unsaved changes?' }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'New memory' })).toBeNull();
    expect(screen.getByLabelText('Summary')).toHaveValue('Unsaved.');
  });

  it('says so when a run’s memory was deleted instead of opening another', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    useAppStore.setState({ profiles: [], pendingMemoryId: 'mem-gone' });
    await backend.saveMemory({
      id: 'mem-other',
      name: 'Other',
      summary: '',
      budgetChars: 8_000,
      entryCount: 0,
      createdAt: '',
      updatedAt: '',
    });
    render(<RunMemoryView />);
    expect(await screen.findByText('That memory was deleted.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Other' })).toBeNull();
  });
});

describe('Add to memory', () => {
  it('adds a finished run to a new memory, once', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    const run = await finishedRun(backend);
    const onMessage = vi.fn();
    const user = userEvent.setup();
    render(<RunMore run={run} onMessage={onMessage} />);
    await user.click(screen.getByRole('button', { name: 'More for this run' }));
    await user.click(screen.getByRole('menuitem', { name: /^Add to memory/ }));
    await user.type(screen.getByLabelText('Memory'), 'Epic 7');
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Add to memory' }),
    );
    await waitFor(() =>
      expect(onMessage).toHaveBeenCalledWith(
        "Added this run to 'Epic 7'. Runs that continue it will know what it did.",
      ),
    );
    await user.click(screen.getByRole('button', { name: 'More for this run' }));
    await user.click(screen.getByRole('menuitem', { name: /^Add to memory/ }));
    await user.clear(screen.getByLabelText('Memory'));
    await user.type(screen.getByLabelText('Memory'), 'epic 7{Enter}');
    await waitFor(() =>
      expect(onMessage).toHaveBeenLastCalledWith("This run is already in 'Epic 7'."),
    );
    expect((await backend.listMemories())[0]?.entryCount).toBe(1);
  });

  it('is not offered for runs still going or dry runs, and the chip opens the memory', async () => {
    const running = {
      id: 'r',
      workflowId: 'w',
      status: 'running',
      startedAt: '2026-11-01T10:00:00Z',
      execution: { options: {}, memory: { id: 'mem-9', name: 'Epic 9', text: '' } },
    } as StoredRun;
    const { rerender } = render(<RunMore run={running} onMessage={() => {}} />);
    expect(screen.queryByRole('button', { name: 'More for this run' })).toBeNull();
    rerender(
      <RunMore
        run={{
          ...running,
          status: 'succeeded',
          execution: { options: { dryRun: true } },
        }}
        onMessage={() => {}}
      />,
    );
    expect(screen.queryByRole('button', { name: 'More for this run' })).toBeNull();
    useAppStore.setState({ view: 'runs', pendingMemoryId: null });
    rerender(<RunMemoryChip run={running} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Memory: Epic 9' }));
    expect(useAppStore.getState()).toMatchObject({
      view: 'runMemory',
      pendingMemoryId: 'mem-9',
    });
  });
});

describe('start form memory', () => {
  it('starts from the workflow memory, explains it and can run without one', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    const run = await finishedRun(backend);
    await backend.rememberRun(run.id, 'Epic PAY-1');
    const onStart = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <StartRunDialog
        workflow={{ ...workflow, defaults: { memory: 'Epic {{input.epic}}' } }}
        initialMode="live"
        onStart={onStart}
        onClose={() => {}}
      />,
    );
    const field = screen.getByLabelText('Memory (optional)');
    expect(field).toHaveValue('Epic {{input.epic}}');
    expect(screen.getByText(/No memory for these inputs/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('epic'), 'PAY-1');
    expect(
      await screen.findByText(/Continues “Epic PAY-1” \(1 run so far\)/),
    ).toBeInTheDocument();
    await user.clear(field);
    expect(screen.getByText(/No memory: this run starts fresh/)).toBeInTheDocument();
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'Start run' }));
    });
    await waitFor(() =>
      expect(onStart).toHaveBeenCalledWith({ epic: 'PAY-1' }, { memory: '' }),
    );
  });
});
