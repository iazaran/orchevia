import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __setMockBackendForTests, type Backend } from './lib/backend';
import {
  createSampleWorkflow,
  type StoredWorkflow,
  type Workflow,
  type WorkflowNode,
} from './lib/workflow';
import { useAppStore } from './store';

let backend: Backend;
let stored: StoredWorkflow;

beforeEach(async () => {
  localStorage.clear();
  backend = __setMockBackendForTests();
  stored = await backend.saveWorkflow({ ...createSampleWorkflow(), id: 'wf', name: 'A' });
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: 'wf',
    overlayRunId: null,
    selectedNodeId: null,
    selectedEdgeId: null,
    workflowSaveStates: {},
    undoSteps: {},
    uiNotices: [],
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  // A save still waiting would reach the next test.
  useAppStore.setState({ overlayRunId: null });
  await useAppStore
    .getState()
    .saveActiveWorkflow()
    .catch(() => undefined);
  document.body.replaceChildren();
});

const store = (): ReturnType<typeof useAppStore.getState> => useAppStore.getState();
const draft = (): Workflow => {
  const open = store().workflows.find((w) => w.id === 'wf');
  if (!open) throw new Error('The workflow is not open.');
  return open.definition;
};
const edit = (change: Partial<Workflow>): void =>
  store().updateActiveWorkflow({ ...draft(), ...change });
const saved = async (name: string): Promise<void> => {
  await vi.waitFor(async () =>
    expect((await backend.getWorkflow('wf'))?.name).toBe(name),
  );
  await vi.waitFor(() => expect(store().workflowSaveStates.wf?.status).toBe('saved'));
};
const steps = (): number => store().undoSteps.wf?.past.length ?? 0;
const versions = async (): Promise<string[]> => {
  const list = await backend.listWorkflowVersions('wf');
  const all = await Promise.all(list.map((v) => backend.getWorkflowVersion('wf', v.id)));
  return all.map((v) => `${v?.definition.name ?? '?'} (${v?.reason ?? '?'})`);
};
function focusField(tag: 'input' | 'select' = 'input'): HTMLElement {
  const field = document.createElement(tag);
  document.body.append(field);
  field.focus();
  return field;
}

describe('undo and redo', () => {
  it('counts every kind of change and saves the result like an edit', async () => {
    const [first] = draft().nodes;
    if (!first) throw new Error('The sample has steps.');
    const added: WorkflowNode = { ...first, id: 'added', type: 'end' };
    edit({ nodes: [...draft().nodes, added] });
    edit({ edges: [...draft().edges, { id: 'e', source: first.id, target: 'added' }] });
    edit({ nodes: draft().nodes.map((n) => ({ ...n, position: { x: 9, y: 9 } })) });
    edit({ inputs: [{ name: 'topic' }] });
    edit({ limits: { maxAgentAttempts: 3 } });
    edit({ name: 'B' });
    expect(steps()).toBe(6);
    await saved('B');
    for (let i = 0; i < 6; i++) store().undoWorkflow();
    expect(draft()).toEqual(stored.definition);
    await saved('A');
    expect((await backend.getWorkflow('wf'))?.definition).toEqual(stored.definition);
    // One more does nothing.
    store().undoWorkflow();
    expect(draft()).toEqual(stored.definition);
    for (let i = 0; i < 6; i++) store().redoWorkflow();
    expect(draft().name).toBe('B');
    expect(draft().nodes.at(-1)?.id).toBe('added');
    await saved('B');
  });

  it('takes typing in one field back at once, and each visit to it on its own', () => {
    const field = focusField();
    for (const name of ['H', 'He', 'Hello']) edit({ name });
    expect(steps()).toBe(1);
    field.blur();
    field.focus();
    edit({ name: 'Hello you' });
    const other = focusField();
    edit({ name: 'Hello you two' });
    expect(steps()).toBe(3);
    other.blur();
    store().undoWorkflow();
    expect(draft().name).toBe('Hello you');
    store().undoWorkflow();
    expect(draft().name).toBe('Hello');
    store().undoWorkflow();
    expect(draft().name).toBe('A');
  });

  it('does not add typing to an earlier change when its first key changed nothing', () => {
    edit({ name: 'Moved' });
    focusField();
    edit({ name: 'Moved' });
    edit({ name: 'Moved x' });
    edit({ name: 'Moved xy' });
    expect(steps()).toBe(2);
    store().undoWorkflow();
    expect(draft().name).toBe('Moved');
  });

  it('counts each choice in a list, and typing after an undo is a new step', () => {
    focusField('select');
    edit({ name: 'one' });
    edit({ name: 'two' });
    expect(steps()).toBe(2);
    focusField();
    edit({ name: 'x' });
    store().undoWorkflow();
    edit({ name: 'y' });
    expect(steps()).toBe(3);
    store().undoWorkflow();
    expect(draft().name).toBe('two');
  });

  it('keeps the selected step unless undo removes it', () => {
    const [first] = draft().nodes;
    if (!first) throw new Error('The sample has steps.');
    edit({ nodes: [...draft().nodes, { ...first, id: 'added' }] });
    store().selectNode('added');
    edit({ name: 'B' });
    store().undoWorkflow();
    expect(store().selectedNodeId).toBe('added');
    store().undoWorkflow();
    expect(store().selectedNodeId).toBeNull();
  });

  it('keeps separate steps for each workflow and drops them on deletion', async () => {
    edit({ name: 'B' });
    await saved('B');
    const other = await backend.saveWorkflow({ ...stored.definition, id: 'other' });
    await store().refreshWorkflows();
    expect(steps()).toBe(1);
    store().selectWorkflow(other.id);
    store().undoWorkflow();
    expect(draft().name).toBe('B');
    store().selectWorkflow('wf');
    store().undoWorkflow();
    expect(draft().name).toBe('A');
    await saved('A');
    await store().deleteWorkflow('wf');
    expect(store().undoSteps).toEqual({});
  });

  it('does nothing while a run is shown', () => {
    edit({ name: 'B' });
    useAppStore.setState({ overlayRunId: 'run' });
    store().undoWorkflow();
    expect(draft().name).toBe('B');
  });

  it('never overwrites a version saved elsewhere', async () => {
    edit({ name: 'B' });
    await saved('B');
    const elsewhere = { ...draft(), name: 'Saved elsewhere' };
    await backend.saveWorkflow(elsewhere);
    const save = vi.spyOn(backend, 'saveWorkflow');
    store().undoWorkflow();
    await vi.waitFor(() => expect(store().workflowSaveStates.wf?.conflict).toBe(true));
    // Undo and redo go on in the draft, but are not sent past the conflict.
    store().redoWorkflow();
    expect(draft().name).toBe('B');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(save).toHaveBeenCalledTimes(1);
    expect((await backend.getWorkflow('wf'))?.name).toBe('Saved elsewhere');
    await store().resolveSaveConflict('wf', 'reload');
    expect(draft().name).toBe('Saved elsewhere');
    expect(store().undoSteps.wf).toBeUndefined();
    store().undoWorkflow();
    expect(draft().name).toBe('Saved elsewhere');
  });

  it('ends its steps when the list shows a version from another device', async () => {
    edit({ name: 'B' });
    await saved('B');
    await store().refreshWorkflows();
    expect(steps()).toBe(1);
    await backend.saveWorkflow({ ...draft(), name: 'Saved elsewhere' });
    await store().refreshWorkflows();
    expect(steps()).toBe(0);
    store().undoWorkflow();
    expect(draft().name).toBe('Saved elsewhere');
  });
});

describe('replacing a workflow as a whole', () => {
  const replace = (
    name: string,
    base?: string,
  ): ReturnType<ReturnType<typeof store>['saveActiveWorkflow']> =>
    store().saveActiveWorkflow({ ...stored.definition, name }, base, 'restore');

  it('saves waiting edits first, so the version before it is complete', async () => {
    edit({ name: 'Typed just now' });
    await replace('Restored', stored.updatedAt);
    expect((await backend.getWorkflow('wf'))?.name).toBe('Restored');
    expect(await versions()).toEqual(['Typed just now (restore)', 'A (edit)']);
    store().undoWorkflow();
    expect(draft().name).toBe('Typed just now');
    await saved('Typed just now');
  });

  it('is one step of its own, even from a focused text field', async () => {
    focusField();
    edit({ name: 'x' });
    await replace('one');
    await replace('two');
    edit({ name: 'y' });
    expect(steps()).toBe(4);
  });

  it('names the reason once, and again only after a failed save', async () => {
    const save = vi.spyOn(backend, 'saveWorkflow');
    save.mockRejectedValueOnce(new Error('disk full'));
    await expect(replace('Restored')).rejects.toThrow('disk full');
    await store().retryWorkflowSave('wf');
    edit({ name: 'Later' });
    await saved('Later');
    expect(save.mock.calls.map((call) => call[3])).toEqual([
      'restore',
      'restore',
      undefined,
    ]);
    expect(await versions()).toEqual(['Restored (edit)', 'A (restore)']);
  });

  it('becomes a conflict when a newer version is already listed', async () => {
    await backend.saveWorkflow({ ...stored.definition, name: 'Saved elsewhere' });
    await store().refreshWorkflows();
    await expect(replace('Restored', stored.updatedAt)).rejects.toThrow('newer');
    expect((await backend.getWorkflow('wf'))?.name).toBe('Saved elsewhere');
    expect(store().workflowSaveStates.wf?.conflict).toBe(true);
    expect(draft().name).toBe('Restored');
    await store().resolveSaveConflict('wf', 'reload');
    // The refused restore leaves no reason behind for the next edit.
    const save = vi.spyOn(backend, 'saveWorkflow');
    edit({ name: 'Edited' });
    await saved('Edited');
    expect(save.mock.calls[0]?.[3]).toBeUndefined();
  });
});
