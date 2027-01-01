import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createDefaultProfile } from '../lib/agents';
import { __setMockBackendForTests, type Backend } from '../lib/backend';
import {
  createEmptyWorkflow,
  type NodeConfig,
  type StoredRun,
  type Workflow,
  type WorkflowNode,
} from '../lib/workflow';
import { useAppStore } from '../store';
import { AutomationsView } from './AutomationsView';
import { ConfirmHost } from './ConfirmDialog';
import { HomeView } from './HomeView';
import { NodeInspector } from './NodeInspector';
import { StartRunDialog } from './RunControls';
import { RunsView } from './RunsView';

/** Start, the steps in a line, End. */
function line(
  id: string,
  name: string,
  steps: { id: string; type: WorkflowNode['type']; config?: NodeConfig }[],
  extra: Partial<Workflow> = {},
): Workflow {
  const nodes = [
    { id: 'start', type: 'start' as const },
    ...steps,
    { id: 'end', type: 'end' as const },
  ].map((node) => ({ position: { x: 0, y: 0 }, config: {}, label: node.id, ...node }));
  return {
    ...createEmptyWorkflow(name),
    id,
    nodes,
    edges: nodes.slice(1).map((node, index) => ({
      id: `e${String(index)}`,
      source: nodes[index]?.id ?? '',
      target: node.id,
    })),
    ...extra,
  };
}
const say = (args: string[] = ['hi']): WorkflowNode => ({
  id: 'say',
  type: 'command',
  position: { x: 0, y: 0 },
  config: { executable: 'echo', args, workingDir: '/repo' },
});
const topic = {
  inputs: [
    { name: 'topic', label: 'Topic', required: true },
    { name: 'tone', default: 'calm' },
  ],
};

let backend: Backend;
beforeEach(() => {
  localStorage.clear();
  backend = __setMockBackendForTests();
  useAppStore.setState({
    workflows: [],
    profiles: [],
    runs: [],
    activeRuns: [],
    runResults: {},
    runResultStatus: {},
    activeRunId: null,
    schedules: [],
    watchers: [],
    notifications: [],
    notificationPrefs: null,
    validation: [],
    overlayRunId: null,
    selectedEdgeId: null,
    selectedNodeId: null,
    activeWorkflowId: null,
  });
});
async function saveAll(...workflows: Workflow[]): Promise<void> {
  for (const workflow of workflows) await backend.saveWorkflow(workflow);
  useAppStore.setState({ workflows: await backend.listWorkflows() });
}

describe('the settings of a step that runs a workflow', () => {
  const config = (): NodeConfig =>
    useAppStore
      .getState()
      .workflows.find((w) => w.id === 'top')
      ?.definition.nodes.find((n) => n.id === 'run')?.config ?? {};
  async function open(step: NodeConfig, ...others: Workflow[]): Promise<void> {
    await saveAll(
      ...others,
      line('top', 'Top', [say(), { id: 'run', type: 'workflow', config: step }], {
        inputs: [{ name: 'names', label: 'Names' }],
      }),
    );
    useAppStore.setState({ activeWorkflowId: 'top', selectedNodeId: 'run' });
    render(<NodeInspector />);
  }

  it('offers the other workflows and a field for each input', async () => {
    const user = userEvent.setup();
    await open(
      {},
      line('leaf', 'Leaf', [say(['{{input.topic}}'])], topic),
      line('up', 'Up', [{ id: 'x', type: 'workflow', config: { workflowId: 'top' } }]),
    );
    const choice = screen.getByRole('combobox', { name: 'Workflow to run' });
    expect(within(choice).queryByRole('option', { name: 'Top' })).toBeNull();
    // It runs this workflow: choosing it would never end.
    expect(within(choice).getByRole('option', { name: /^Up \(/ })).toBeDisabled();
    await user.selectOptions(choice, 'leaf');
    expect(config().workflowId).toBe('leaf');
  });

  it('writes values, the list and what a failed item does', async () => {
    const user = userEvent.setup();
    await open(
      { workflowId: 'leaf' },
      line('leaf', 'Leaf', [say(['{{input.topic}}'])], topic),
    );
    const field = screen.getByRole('combobox', { name: 'Topic (required)' });
    await user.type(field, 'cats');
    expect(config().workflowInputs).toEqual({ topic: 'cats' });
    // An empty value is no value: the default of the other workflow counts.
    await user.clear(field);
    expect(config().workflowInputs).toBeUndefined();
    expect(screen.getByRole('combobox', { name: 'tone' })).toHaveAttribute(
      'placeholder',
      'Default: calm',
    );

    await user.click(screen.getByRole('checkbox', { name: /for each item/ }));
    expect(config().forEach).toBe('');
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Take the list from' }),
      'Input: Names',
    );
    expect(config().forEach).toBe('{{input.names}}');
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'When an item fails' }),
      'continue',
    );
    expect(config().onItemFailure).toBe('continue');
    await user.click(screen.getByRole('checkbox', { name: /for each item/ }));
    expect(config()).toEqual({ workflowId: 'leaf' });
  });

  it('keeps every value on another choice and names those without an input', async () => {
    const user = userEvent.setup();
    const values = { topic: 'cats', file: '{{item}}' };
    await open(
      // As a draft leaves it: the name of the input was a guess.
      { workflowInputs: values, forEach: 'a' },
      line('other', 'Other', [say()]),
      line('leaf', 'Leaf', [say(['{{input.topic}}'])], topic),
    );
    const choice = screen.getByRole('combobox', { name: 'Workflow to run' });
    // A wrong first choice loses nothing either.
    await user.selectOptions(choice, 'other');
    expect(screen.getAllByRole('button', { name: 'Remove this value' })).toHaveLength(2);
    await user.selectOptions(choice, 'leaf');
    expect(config()).toEqual({
      workflowId: 'leaf',
      forEach: 'a',
      workflowInputs: values,
    });
    expect(screen.getByRole('combobox', { name: 'Topic (required)' })).toHaveValue(
      'cats',
    );
    expect(screen.getByText(/has no input “file”/)).toHaveTextContent('{{item}}');
    const issues = await backend.validateWorkflow(
      useAppStore.getState().workflows.find((w) => w.id === 'top')!.definition,
    );
    expect(issues.map((i) => i.code)).toContain('nested-input-unknown');
  });

  it('takes any legal input name', async () => {
    const user = userEvent.setup();
    const inputs = ['constructor', '__proto__'].map((name) => ({ name, required: true }));
    await open(
      { workflowId: 'leaf' },
      line('leaf', 'Leaf', [say(['{{input.constructor}}'])], { inputs }),
    );
    for (const { name } of inputs) {
      const field = screen.getByRole('combobox', { name: `${name} (required)` });
      expect(field).toHaveValue('');
      await user.type(field, 'cats');
      expect(field).toHaveValue('cats');
    }
    expect(Object.entries(config().workflowInputs ?? {})).toEqual([
      ['constructor', 'cats'],
      ['__proto__', 'cats'],
    ]);
  });

  it('removes a value for an input that is not there any more', async () => {
    const user = userEvent.setup();
    await open(
      { workflowId: 'leaf', workflowInputs: { topic: 'cats', old: 'x' } },
      line('leaf', 'Leaf', [say(['{{input.topic}}'])], topic),
    );
    expect(screen.getByText(/has no input “old”/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove this value' }));
    expect(config().workflowInputs).toEqual({ topic: 'cats' });
    await user.click(screen.getByRole('button', { name: 'Open this workflow' }));
    expect(useAppStore.getState().activeWorkflowId).toBe('leaf');
  });
});

describe('runs a step started', () => {
  const gate = { id: 'gate', type: 'approval' as const };
  async function start(leaf: Workflow, step: NodeConfig): Promise<string> {
    await saveAll(
      leaf,
      line('top', 'Top', [
        { id: 'run', type: 'workflow', config: { workflowId: 'leaf', ...step } },
      ]),
    );
    const { runId } = await backend.runWorkflow('top');
    return runId;
  }
  const until = async (id: string, status: StoredRun['status']): Promise<void> => {
    await waitFor(async () => expect((await backend.getRun(id))?.status).toBe(status), {
      timeout: 8000,
    });
  };
  async function show(id: string): Promise<void> {
    await act(async () => {
      await useAppStore.getState().refreshRuns();
      await useAppStore.getState().selectRun(id);
    });
    render(<RunsView />);
  }

  it('lists each item with its state and opens its run, and back', async () => {
    const user = userEvent.setup();
    const id = await start(line('leaf', 'Leaf', [say()]), { forEach: 'one\ntwo' });
    await until(id, 'succeeded');
    await show(id);
    const list = await screen.findByRole('list', { name: 'Runs of Leaf' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).getAllByText('succeeded')).toHaveLength(2);
    expect(screen.getByText(/2 of 2 done/)).toBeInTheDocument();
    // The list result reads as text, not as the JSON later steps get.
    const report = screen.getByRole('region', { name: 'Run report' });
    expect(within(report).getByRole('heading', { name: '1. one' })).toBeInTheDocument();

    await user.click(within(list).getByRole('button', { name: 'Open run for 2. two' }));
    expect(await screen.findByText(/item 2 of 2: two/)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Run details' })).toHaveFocus(),
    );
    const child = useAppStore.getState().activeRunId;
    // It belongs to the run that started it.
    expect(
      screen.getByRole('button', { name: `Delete run '${String(child)}'` }),
    ).toBeDisabled();
    await user.click(
      await screen.findByRole('button', { name: 'Open the run of “Top”' }),
    );
    await waitFor(() => expect(useAppStore.getState().activeRunId).toBe(id));
  }, 20_000);

  it('says so when a run below is not there any more', async () => {
    const user = userEvent.setup();
    const id = await start(line('leaf', 'Leaf', [say()]), { forEach: 'one\ntwo' });
    await until(id, 'succeeded');
    await show(id);
    const list = await screen.findByRole('list', { name: 'Runs of Leaf' });
    const get = vi.spyOn(backend, 'getRun');
    get.mockRejectedValue(new Error('The computer is offline.'));
    await user.click(within(list).getByRole('button', { name: 'Open run for 1. one' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('offline');
    // Not proof that it is gone, so it can be tried again.
    expect(within(list).getAllByRole('button')).toHaveLength(2);

    get.mockResolvedValue(null);
    await user.click(within(list).getByRole('button', { name: 'Open run for 1. one' }));
    expect(
      await within(list).findByText('run not available any more'),
    ).toBeInTheDocument();
    expect(screen.getByText(/It may have been deleted/)).toBeInTheDocument();
    expect(within(list).getAllByRole('button')).toHaveLength(1);
    expect(useAppStore.getState().activeRunId).toBe(id);
    expect(screen.getByRole('region', { name: 'Run details' })).toHaveFocus();
  }, 20_000);

  it('shows an old dry run that stored other data under the same name', async () => {
    await saveAll(line('odd', 'Odd', [say()]));
    const { runId } = await backend.runWorkflow('odd');
    await until(runId, 'succeeded');
    const rows = await backend.getRunResults(runId);
    const odd = { workflowName: 'Leaf', results: [null] };
    const fine = { workflowName: 'Leaf', results: [{ status: 'succeeded' }] };
    for (const nested of [odd, fine]) {
      vi.spyOn(backend, 'getRunResults').mockResolvedValue(
        rows.map((row) => ({ ...row, structuredJson: JSON.stringify({ nested }) })),
      );
      await act(async () => {
        await useAppStore.getState().refreshRuns();
        await useAppStore.getState().selectRun(runId);
      });
      const { unmount } = render(<RunsView />);
      expect(await screen.findByRole('list', { name: 'Steps' })).toBeInTheDocument();
      expect(screen.queryByRole('list', { name: 'Runs of Leaf' })).toBeNull();
      unmount();
    }
  }, 20_000);

  it('a waiting run below holds this one and is one click away', async () => {
    const user = userEvent.setup();
    const id = await start(line('leaf', 'Leaf', [gate]), {});
    await until(id, 'paused');
    await show(id);
    const open = await screen.findByRole('button', { name: 'Open the waiting run' });
    expect(screen.queryByRole('button', { name: 'Approve & continue' })).toBeNull();
    expect(screen.queryByLabelText(/Note \(optional/)).toBeNull();
    expect(screen.getByText('waits for you')).toBeInTheDocument();
    expect(screen.getByText('A run it started waits for you')).toBeInTheDocument();
    await user.click(open);
    await user.click(await screen.findByRole('button', { name: 'Approve & continue' }));
    await until(id, 'succeeded');
  }, 20_000);

  it('waits, not works, while its own run is paused between two items', async () => {
    const profile = await backend.saveAgentProfile(createDefaultProfile('claude'));
    const ask = {
      id: 'ask',
      type: 'agent' as const,
      config: { agentProfileId: profile.id, prompt: 'Hi', workingDir: '/repo' },
    };
    await saveAll(
      line('leaf', 'Leaf', [ask]),
      line('top', 'Top', [
        { id: 'run', type: 'workflow', config: { workflowId: 'leaf', forEach: 'a\nb' } },
      ]),
    );
    const { runId } = await backend.runWorkflow('top', undefined, {
      maxAgentAttempts: 1,
    });
    await until(runId, 'paused');
    await show(runId);
    const details = await screen.findByRole('region', { name: 'Run details' });
    expect(await within(details).findByText(/1 of 2 done/)).toBeInTheDocument();
    expect(within(details).queryByText('running')).toBeNull();
    expect(within(details).queryByText(/1 running/)).toBeNull();
    expect(within(details).getAllByText('waiting').length).toBeGreaterThan(0);
  }, 20_000);

  it('deleting names the worktree folders that may stay, also those below', async () => {
    const user = userEvent.setup();
    const id = await start(line('leaf', 'Leaf', [say()]), { forEach: 'one\ntwo' });
    await until(id, 'succeeded');
    const read = vi
      .spyOn(backend, 'runWorktreeFolders')
      .mockResolvedValue(['/work/a', '/work/b']);
    const remove = vi.spyOn(backend, 'deleteRun');
    await show(id);
    render(<ConfirmHost />);
    await user.click(screen.getByRole('button', { name: `Delete run '${id}'` }));
    expect(await screen.findByText(/folders stay: \/work\/a, \/work\/b/)).toBeVisible();
    expect(read).toHaveBeenCalledExactlyOnceWith(id, undefined);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(remove).not.toHaveBeenCalled();

    // An older version on the computer cannot answer: the rule still shows.
    read.mockRejectedValue(new Error('Unknown command'));
    await user.click(screen.getByRole('button', { name: /Clear finished/ }));
    expect(await screen.findByText(/only when Git has everything/)).toBeVisible();
    expect(read).toHaveBeenLastCalledWith(null, undefined);
  }, 20_000);

  it('Home names the waiting run once, and counts a running one once', async () => {
    const id = await start(line('leaf', 'Leaf', [gate]), {});
    await until(id, 'paused');
    await act(async () => {
      await useAppStore.getState().refreshRuns();
      await useAppStore.getState().refreshActiveRuns();
    });
    expect(useAppStore.getState().activeRuns).toHaveLength(2);
    render(<HomeView />);
    expect(await screen.findByText('1 waiting for you')).toBeInTheDocument();
  }, 20_000);
});

it('a dry run follows the workflow of a step instead of simulating it', async () => {
  const top = line('top', 'Top', [
    say(),
    { id: 'run', type: 'workflow', config: { workflowId: 'leaf' } },
  ]);
  await saveAll(line('leaf', 'Leaf', [say()]), top);
  render(
    <StartRunDialog
      workflow={top}
      initialMode="dry"
      onClose={() => undefined}
      onStart={() => Promise.resolve()}
    />,
  );
  const fixtures = await screen.findByRole('textbox', {
    name: 'Results of the steps (JSON)',
  });
  expect(fixtures).toHaveDisplayValue(/"say"/);
  expect(fixtures).not.toHaveDisplayValue(/"run"/);
  expect(screen.getByText(/goes through that workflow as a dry run/)).toBeVisible();
});

describe('automations approve what the workflows below may do', () => {
  beforeEach(async () => {
    await backend.saveAgentProfile(createDefaultProfile('claude'));
    await saveAll(
      line('leaf', 'Leaf', [say()]),
      line('top', 'Top', [
        { id: 'run', type: 'workflow', config: { workflowId: 'leaf' } },
      ]),
    );
  });
  const openEditor = async (
    label: string,
  ): Promise<ReturnType<typeof userEvent.setup>> => {
    const user = userEvent.setup();
    useAppStore.setState({
      schedules: await backend.listSchedules(),
      watchers: await backend.listWatchers(),
    });
    render(<AutomationsView />);
    if (label === 'Edit') {
      await user.click(screen.getByRole('button', { name: label }));
      return user;
    }
    await user.click(screen.getByRole('button', { name: '+ New automation' }));
    await user.click(screen.getByRole('button', { name: new RegExp(`^${label}`) }));
    return user;
  };

  it('a schedule stores what was shown', async () => {
    const user = await openEditor('At a time');
    await user.selectOptions(screen.getByLabelText('Workflow to run'), 'top');
    expect(
      await screen.findByText(/This workflow runs other workflows/),
    ).toHaveTextContent(/Modify local files/);
    await user.click(screen.getByRole('checkbox', { name: /without asking me/ }));
    await user.click(screen.getByRole('button', { name: 'Save schedule' }));
    await waitFor(async () => {
      expect((await backend.listSchedules())[0]?.approvedRisks).toContain('localWrite');
    });
  });

  it('a workflow without such steps stores nothing', async () => {
    const user = await openEditor('At a time');
    await user.selectOptions(screen.getByLabelText('Workflow to run'), 'leaf');
    expect(screen.queryByText(/This workflow runs other workflows/)).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: /without asking me/ }));
    await user.click(screen.getByRole('button', { name: 'Save schedule' }));
    await waitFor(async () => expect(await backend.listSchedules()).toHaveLength(1));
    expect((await backend.listSchedules())[0]).not.toHaveProperty('approvedRisks');
  });

  it('a watcher that asks for review again is approved by saving it', async () => {
    await backend.saveWatcher({
      id: 'watch',
      name: 'Folder',
      workflowId: 'top',
      kind: 'folderChanged',
      repoDir: '/repo',
      enabled: false,
      checkIntervalSecs: 60,
    });
    const user = await openEditor('Edit');
    await user.click(screen.getByRole('checkbox', { name: /starts by itself/ }));
    const save = screen.getByRole('button', { name: 'Save automation' });
    await screen.findByText(/This workflow runs other workflows/);
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    await waitFor(async () => {
      expect((await backend.listWatchers())[0]).toMatchObject({ enabled: true });
    });
    expect((await backend.listWatchers())[0]?.approvedRisks).toContain('localWrite');
  });
});
