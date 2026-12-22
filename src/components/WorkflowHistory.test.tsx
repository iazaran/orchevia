import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { WorkflowsView } from './WorkflowsView';
import { ConfirmHost } from './ConfirmDialog';
import { __setMockBackendForTests, type Backend } from '../lib/backend';
import {
  createSampleWorkflow,
  type StoredWorkflow,
  type Workflow,
} from '../lib/workflow';
import { expectNoAxeViolations } from '../test/axe';
import { useAppStore } from '../store';

vi.mock('./WorkflowCanvas', () => ({
  WorkflowCanvas: ({
    workflow,
    readOnly,
  }: {
    workflow: Workflow;
    readOnly?: boolean;
  }) => (
    <section aria-label="Canvas">
      {readOnly ? 'Read-only ' : 'Editable '}
      {workflow.name}
      {workflow.nodes.map((n) => (
        <button key={n.id} onClick={() => useAppStore.getState().selectNode(n.id)}>
          Step {n.label}
        </button>
      ))}
    </section>
  ),
}));

function open(): void {
  render(
    <main>
      <WorkflowsView />
      <ConfirmHost />
    </main>,
  );
}

let backend: Backend;
let stored: StoredWorkflow;
let user: UserEvent;

beforeEach(async () => {
  localStorage.clear();
  backend = __setMockBackendForTests();
  const sample = createSampleWorkflow();
  const first = await backend.saveWorkflow({
    ...sample,
    id: 'wf',
    name: 'Morning check',
  });
  stored = await backend.saveWorkflow(
    { ...first.definition, name: 'Evening check', nodes: sample.nodes.slice(0, -1) },
    undefined,
    undefined,
    'refine',
  );
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: 'wf',
    overlayRunId: null,
    overlayWorkflow: null,
    selectedNodeId: null,
    selectedEdgeId: null,
    workflowSaveStates: {},
    undoSteps: {},
    validation: [],
  });
  user = userEvent.setup();
  open();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await act(() =>
    useAppStore
      .getState()
      .saveActiveWorkflow()
      .catch(() => undefined),
  );
});

const canvas = (): HTMLElement => screen.getByRole('region', { name: 'Canvas' });
const panel = (): HTMLElement =>
  screen.getByRole('complementary', { name: 'Workflow history' });
const closed = (): void => {
  expect(screen.queryByRole('complementary', { name: 'Workflow history' })).toBeNull();
};
async function openHistory(): Promise<void> {
  await user.click(screen.getByRole('button', { name: 'More workflow actions' }));
  await user.click(screen.getByRole('menuitem', { name: /^History/ }));
}
async function openVersion(): Promise<void> {
  await openHistory();
  await user.click(
    await within(panel()).findByRole('button', { name: /Before a refined draft/ }),
  );
  await within(panel()).findByRole('region', { name: 'Selected version' });
}
const savedName = async (): Promise<string | undefined> =>
  (await backend.getWorkflow('wf'))?.name;

it('shows an earlier version read-only beside what restoring it changes', async () => {
  await openVersion();
  expect(canvas()).toHaveTextContent('Read-only Morning check');
  const detail = within(
    within(panel()).getByRole('region', { name: 'Selected version' }),
  );
  expect(detail.getByText('Rename the workflow to “Morning check”')).toBeVisible();
  expect(detail.getByText(/^Add /)).toBeVisible();
  expect(screen.getByRole('button', { name: '✦ Refine' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '▶ Run' })).toBeDisabled();
  await expectNoAxeViolations();
  // The canvas shows the settings of its steps in the panel, not an editor.
  await user.click(screen.getByRole('button', { name: 'Step Run Command' }));
  expect(detail.getByText('Settings of “Run Command”')).toBeVisible();
  expect(detail.getByText(/Hello from Orchevia/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Back to editing' }));
  expect(canvas()).toHaveTextContent('Editable Evening check');
  expect(within(panel()).getByRole('button', { name: /Current version/ })).toHaveFocus();
  expect(await savedName()).toBe('Evening check');
});

it('restores a version as a new save that undo takes back', async () => {
  await openVersion();
  await user.click(within(panel()).getByRole('button', { name: 'Restore' }));
  await waitFor(async () => expect(await savedName()).toBe('Morning check'));
  expect(canvas()).toHaveTextContent('Editable Morning check');
  expect(await screen.findByText(/Restored the version from/)).toBeVisible();
  expect(
    await within(panel()).findByRole('button', { name: /Before an older version/ }),
  ).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Undo' }));
  expect(canvas()).toHaveTextContent('Editable Evening check');
  await waitFor(async () => expect(await savedName()).toBe('Evening check'));
  await user.click(screen.getByRole('button', { name: 'Redo' }));
  expect(canvas()).toHaveTextContent('Editable Morning check');
  expect(screen.getByRole('button', { name: 'Redo' })).toBeDisabled();
});

it('saves a version as a separate workflow and names its source', async () => {
  const save = vi.spyOn(backend, 'saveWorkflow');
  await openVersion();
  await user.click(within(panel()).getByRole('button', { name: 'Save as copy' }));
  await waitFor(() =>
    expect(canvas()).toHaveTextContent('Editable Morning check (copy)'),
  );
  expect(save).toHaveBeenCalledTimes(1);
  expect(save.mock.calls[0]?.[2]).toBe('wf');
  expect(await savedName()).toBe('Evening check');
  closed();
});

it('does not restore over a version from another device', async () => {
  await openVersion();
  await backend.saveWorkflow({ ...stored.definition, name: 'Saved elsewhere' });
  await act(() => useAppStore.getState().refreshWorkflows());
  await user.click(within(panel()).getByRole('button', { name: 'Restore' }));
  expect(await screen.findByRole('button', { name: 'Use newer version' })).toBeEnabled();
  expect(await savedName()).toBe('Saved elsewhere');
  expect(canvas()).toHaveTextContent('Editable Morning check');
  // Another version cannot be restored before that choice.
  await user.click(
    within(panel()).getByRole('button', { name: /Before a refined draft/ }),
  );
  expect(await within(panel()).findByText(/choose which version/)).toBeVisible();
  expect(within(panel()).getByRole('button', { name: 'Restore' })).toBeDisabled();
  expect(within(panel()).getByRole('button', { name: 'Save as copy' })).toBeEnabled();
});

it('offers another try when the list fails and explains a version that is gone', async () => {
  vi.spyOn(backend, 'listWorkflowVersions').mockRejectedValueOnce(
    new Error('No answer.'),
  );
  await openHistory();
  expect(await within(panel()).findByText(/No answer\./)).toBeVisible();
  await user.click(within(panel()).getByRole('button', { name: 'Try again' }));
  const version = await within(panel()).findByRole('button', { name: /refined draft/ });
  expect(within(panel()).queryByText(/No answer\./)).toBeNull();
  vi.spyOn(backend, 'getWorkflowVersion').mockResolvedValueOnce(null);
  await user.click(version);
  expect(await within(panel()).findByText(/no longer kept/)).toBeVisible();
  expect(canvas()).toHaveTextContent('Editable Evening check');
});

it('says so when there is no earlier version yet', async () => {
  const fresh = await backend.saveWorkflow({ ...stored.definition, id: 'fresh' });
  await act(() => useAppStore.getState().refreshWorkflows());
  act(() => useAppStore.getState().selectWorkflow(fresh.id));
  await openHistory();
  expect(await within(panel()).findByText(/No earlier versions yet/)).toBeVisible();
});

it('makes room for the step settings when a step is selected to edit it', async () => {
  await openHistory();
  await user.click(screen.getByRole('button', { name: 'Step Run Command' }));
  closed();
  expect(screen.getByRole('complementary', { name: 'Node inspector' })).toBeVisible();
});

it('undoes with the keyboard outside text fields only', async () => {
  const name = (value: string): void =>
    act(() =>
      useAppStore.getState().updateActiveWorkflow({ ...stored.definition, name: value }),
    );
  name('One');
  name('Two');
  await user.keyboard('{Control>}z{/Control}');
  expect(canvas()).toHaveTextContent('Editable One');
  await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
  expect(canvas()).toHaveTextContent('Editable Two');
  await user.keyboard('{Control>}z{/Control}{Control>}y{/Control}');
  expect(canvas()).toHaveTextContent('Editable Two');

  // A text field keeps the key for its own typing.
  await user.click(screen.getByRole('button', { name: 'Step Run Command' }));
  const label = screen.getByRole('textbox', { name: 'Label' });
  await user.click(label);
  let prevented = true;
  document.addEventListener('keydown', (e) => (prevented = e.defaultPrevented), {
    once: true,
  });
  await user.keyboard('{Control>}');
  document.addEventListener('keydown', (e) => (prevented = e.defaultPrevented), {
    once: true,
  });
  await user.keyboard('z{/Control}');
  expect(prevented).toBe(false);
  expect(canvas()).toHaveTextContent('Editable Two');
  await user.click(document.body);

  // Neither an open dialog nor a version on the canvas lets it change anything.
  await user.click(screen.getByRole('button', { name: 'More workflow actions' }));
  await user.click(screen.getByRole('menuitem', { name: /^Samples/ }));
  screen.getByRole('button', { name: 'Close samples' }).focus();
  await user.keyboard('{Control>}z{/Control}');
  expect(canvas()).toHaveTextContent('Editable Two');
  await user.click(screen.getByRole('button', { name: 'Close samples' }));
  await openVersion();
  await user.click(document.body);
  await user.keyboard('{Control>}z{/Control}');
  expect(useAppStore.getState().workflows[0]?.name).toBe('Two');
});

it('offers undo, redo and history on narrow screens', async () => {
  cleanup();
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: true }));
  try {
    open();
    act(() =>
      useAppStore.getState().updateActiveWorkflow({ ...stored.definition, name: 'New' }),
    );
    await user.click(screen.getByRole('button', { name: 'More workflow actions' }));
    expect(screen.getByRole('menuitem', { name: 'Redo' })).toBeDisabled();
    await user.click(screen.getByRole('menuitem', { name: 'Undo' }));
    expect(canvas()).toHaveTextContent('Editable Evening check');
    await openVersion();
    expect(screen.getByRole('radio', { name: 'Details' })).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Close history' }));
    closed();
    expect(canvas()).toHaveTextContent('Editable Evening check');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('types a step name as one change', async () => {
  await user.click(screen.getByRole('button', { name: 'Step Run Command' }));
  const label = screen.getByRole('textbox', { name: 'Label' });
  await user.clear(label);
  await user.type(label, 'Say hello');
  expect(screen.getByRole('button', { name: 'Step Say hello' })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Undo' }));
  expect(screen.getByRole('button', { name: 'Step Run Command' })).toBeVisible();
  expect(label).toHaveValue('Run Command');
  expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled();
});
