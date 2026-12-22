import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import * as backendModule from '../lib/backend';
import { createEmptyWorkflow, type StoredWorkflow, type Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { ConfirmHost } from './ConfirmDialog';
import { WorkflowsView } from './WorkflowsView';

vi.mock('./WorkflowCanvas', () => ({ WorkflowCanvas: () => null }));
vi.mock('./NodeInspector', () => ({ NodeInspector: () => null }));

const FOLDER = '/work/app';
let backend: ReturnType<typeof backendModule.__setMockBackendForTests>;
const user = userEvent.setup();

function file(name: string): string {
  return JSON.stringify({
    version: 1,
    name,
    nodes: [
      { key: 'start', type: 'start', config: {} },
      { key: 'check', type: 'command', config: { executable: 'make', args: ['check'] } },
      { key: 'end', type: 'end', config: {} },
    ],
    edges: [
      { from: 'start', to: 'check' },
      { from: 'check', to: 'end' },
    ],
    defaults: { repoDir: '.' },
  });
}

async function show(workflow: Workflow): Promise<StoredWorkflow> {
  const stored = await backend.saveWorkflow(workflow);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    workflowSaveStates: {},
    profiles: [],
    validation: [],
    overlayRunId: null,
    uiNotices: [],
  });
  render(
    <>
      <WorkflowsView />
      <ConfirmHost />
    </>,
  );
  return stored;
}

async function choose(item: RegExp): Promise<void> {
  await user.click(screen.getByRole('button', { name: 'More workflow actions' }));
  await user.click(screen.getByRole('menuitem', { name: item }));
}

/** A workflow here that belongs to `notes.json`. */
async function linked(): Promise<StoredWorkflow> {
  backend.projectFiles.write(FOLDER, 'notes.json', file('Weekly notes'));
  const { text, stamp } = await backend.readProjectFile(FOLDER, 'notes.json');
  const workflow = await backend.decodeWorkflowDocument(text);
  const stored = await show({ ...workflow, id: 'wf-linked' });
  await backend.linkProjectFile(stored.id, FOLDER, 'notes.json', stamp);
  return stored;
}

beforeEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  backend = backendModule.__setMockBackendForTests();
});

it('imports a workflow from a project folder after a review', async () => {
  backend.projectFiles.write(FOLDER, 'notes.json', file('Weekly notes'));
  backend.projectFiles.write(FOLDER, 'broken.json', '{');
  await show(createEmptyWorkflow('Mine'));
  await choose(/Open from a project folder/);
  await user.type(await screen.findByLabelText('Project folder'), FOLDER);
  await user.click(screen.getByRole('button', { name: 'Show workflows' }));
  const rows = within(await screen.findByRole('list', { name: 'Workflow files' }));
  expect(rows.getByText('New')).toBeVisible();
  expect(rows.getByText('Cannot open')).toBeVisible();
  expect(rows.getByText(/notes\.json · 1 step · Read repository/)).toBeVisible();

  const save = vi.spyOn(backend, 'saveWorkflow');
  await user.click(rows.getByRole('button', { name: 'Review Weekly notes' }));
  expect(await screen.findByText('Modify local files')).toBeVisible();
  expect(document.querySelector('.transfer-output')?.textContent).toContain('"make"');
  expect(save).not.toHaveBeenCalled();

  await user.click(screen.getByRole('button', { name: 'Create workflow' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const active = useAppStore.getState().activeWorkflowId ?? '';
  const stored = await backend.getWorkflow(active);
  expect(stored?.name).toBe('Weekly notes');
  expect(stored?.definition.defaults?.repoDir).toBe(FOLDER);
  expect(await backend.projectFileLink(active)).toEqual({
    folder: FOLDER,
    file: 'notes.json',
  });

  // The same folder is offered again, and the file is not new any more.
  await choose(/Open from a project folder/);
  expect(await screen.findByLabelText('Project folder')).toHaveValue(FOLDER);
  await user.click(screen.getByRole('button', { name: 'Show workflows' }));
  expect(await screen.findByText('Same as yours')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Open Weekly notes' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const names = (await backend.listWorkflows()).map((w) => w.name);
  expect(names.filter((name) => name === 'Weekly notes')).toHaveLength(1);
});

it('says before an import what the workflows that a file runs can do', async () => {
  const all = {
    version: 1,
    name: 'All',
    nodes: [{ key: 'below', type: 'workflow', config: { workflowId: './notes.json' } }],
    edges: [],
  };
  backend.projectFiles.write(FOLDER, 'all.json', JSON.stringify(all));
  await show(createEmptyWorkflow('Mine'));
  await choose(/Open from a project folder/);
  await user.type(await screen.findByLabelText('Project folder'), FOLDER);
  await user.click(screen.getByRole('button', { name: 'Show workflows' }));
  await user.click(await screen.findByRole('button', { name: 'Review All' }));
  expect(await screen.findByText(/^Run a workflow that was not found/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Back' }));
  backend.projectFiles.write(FOLDER, 'notes.json', file('Weekly notes'));
  await user.click(screen.getByRole('button', { name: 'Show workflows' }));
  await user.click(await screen.findByRole('button', { name: 'Review All' }));
  expect(await screen.findByText('Modify local files')).toBeVisible();
  expect(screen.queryByText(/was not found/)).toBeNull();
});

it('takes the newer version and keeps the steps where they are', async () => {
  const stored = await linked();
  const placed = structuredClone(stored.definition);
  placed.nodes[1]!.position = { x: 700, y: 70 };
  await backend.saveWorkflow(placed);
  await useAppStore.getState().refreshWorkflows();
  backend.projectFiles.write(FOLDER, 'notes.json', file('Team notes'));
  await choose(/Open from a project folder/);
  await screen.findByLabelText('Project folder');
  await user.click(screen.getByRole('button', { name: 'Show workflows' }));
  expect(await screen.findByText('Changed in the folder')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Review Team notes' }));
  await user.click(await screen.findByRole('button', { name: 'Use newer version' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const after = await backend.getWorkflow(stored.id);
  expect(after?.name).toBe('Team notes');
  expect(after?.definition.nodes[1]?.position).toEqual({ x: 700, y: 70 });
  expect((await backend.listProjectFiles(FOLDER)).files[0]?.state).toBe('same');
});

it('saves to the folder, and asks when the file changed there too', async () => {
  const stored = await linked();
  await backend.saveWorkflow({ ...stored.definition, name: 'My notes' });
  await useAppStore.getState().refreshWorkflows();
  await choose(/Save to project folder/);
  expect(await screen.findByLabelText('File name')).toHaveValue('notes.json');
  const saveFile = screen.getByRole('button', { name: 'Save file' });
  await waitFor(() => expect(saveFile).toBeEnabled());
  expect(document.querySelector('.transfer-output')?.textContent).toContain('My notes');
  await user.click(saveFile);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const written = await backend.readProjectFile(FOLDER, 'notes.json');
  expect(JSON.parse(written.stamp)).toMatchObject({
    name: 'My notes',
    defaults: { repoDir: '.' },
  });

  backend.projectFiles.write(FOLDER, 'notes.json', file('Theirs'));
  await choose(/Save to project folder/);
  expect(await screen.findByText(/also changed in the project folder/)).toBeVisible();
  // Their version is shown before it can be used.
  const newer = screen.getByRole('button', { name: 'Use newer version' });
  await waitFor(() => expect(newer).toBeEnabled());
  expect(document.querySelector('.transfer-output')?.textContent).toContain('Theirs');
  expect(screen.queryByRole('button', { name: 'Save file' })).toBeNull();
  // Dropping one's own changes needs a second yes.
  await user.click(newer);
  const question = await screen.findByRole('alertdialog', { name: /newer version of/ });
  await user.click(within(question).getByRole('button', { name: 'Cancel' }));
  expect((await backend.getWorkflow(stored.id))?.name).toBe('My notes');

  await user.click(screen.getByRole('button', { name: 'Keep mine as a copy' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const names = (await backend.listWorkflows()).map((w) => w.name).sort();
  expect(names).toEqual(expect.arrayContaining(['My notes (copy)', 'Theirs']));
  expect(names).not.toContain('My notes');
  expect((await backend.getWorkflow(stored.id))?.name).toBe('Theirs');
  const { activeWorkflowId, workflows } = useAppStore.getState();
  expect(workflows.find((w) => w.id === activeWorkflowId)?.name).toBe('My notes (copy)');
});

it('never links or takes a file that changed after the person saw it', async () => {
  const { definition, id } = await linked();
  backend.projectFiles.forget(id);
  const open = async (): Promise<void> => {
    await choose(/Open from a project folder/);
    await screen.findByLabelText('Project folder');
    await user.click(screen.getByRole('button', { name: 'Show workflows' }));
  };
  await open();
  const row = await screen.findByRole('button', { name: 'Open Weekly notes' });
  backend.projectFiles.write(FOLDER, 'notes.json', file('Other'));
  await user.click(row);
  // The list shows the file as it is now, and nothing was linked.
  expect(await screen.findByText(/changed while you looked at it/)).toBeVisible();
  expect(await screen.findByRole('button', { name: 'Review Other' })).toBeEnabled();
  expect(await backend.projectFileLink(id)).toBeNull();

  const seen = file('Weekly notes');
  backend.projectFiles.write(FOLDER, 'notes.json', seen);
  await backend.linkProjectFile(id, FOLDER, 'notes.json', seen);
  backend.projectFiles.write(FOLDER, 'notes.json', file('Team notes'));
  await user.click(screen.getByRole('button', { name: 'Show workflows' }));
  await user.click(await screen.findByRole('button', { name: 'Review Team notes' }));
  const take = await screen.findByRole('button', { name: 'Use newer version' });
  backend.projectFiles.write(FOLDER, 'notes.json', file('Even newer'));
  await user.click(take);
  expect(await screen.findByText(/changed while you looked at it/)).toBeVisible();
  expect(await screen.findByRole('button', { name: 'Review Even newer' })).toBeEnabled();
  expect((await backend.getWorkflow(id))?.definition).toEqual(definition);
});

it('shows the new preview when the workflow changed before the save', async () => {
  const stored = await linked();
  await backend.saveWorkflow({ ...stored.definition, name: 'My notes' });
  await useAppStore.getState().refreshWorkflows();
  await choose(/Save to project folder/);
  const saveFile = await screen.findByRole('button', { name: 'Save file' });
  await waitFor(() => expect(saveFile).toBeEnabled());
  await backend.saveWorkflow({ ...stored.definition, name: 'Changed elsewhere' });
  await user.click(saveFile);
  expect(await screen.findByText(/Read the new preview/)).toBeVisible();
  await waitFor(() =>
    expect(document.querySelector('.transfer-output')?.textContent).toContain(
      'Changed elsewhere',
    ),
  );
  expect(screen.getByText(/Read the new preview/)).toBeVisible();
  const { stamp } = await backend.readProjectFile(FOLDER, 'notes.json');
  expect(stamp).toBe(file('Weekly notes'));

  // The same for a file that changes twice.
  await waitFor(() => expect(saveFile).toBeEnabled());
  backend.projectFiles.write(FOLDER, 'notes.json', file('Theirs'));
  await user.click(saveFile);
  const copy = await screen.findByRole('button', { name: 'Keep mine as a copy' });
  await waitFor(() => expect(copy).toBeEnabled());
  backend.projectFiles.write(FOLDER, 'notes.json', file('Theirs again'));
  await user.click(copy);
  expect(await screen.findByText(/changed while you looked at it/)).toBeVisible();
  await waitFor(() =>
    expect(document.querySelector('.transfer-output')?.textContent).toContain(
      'Theirs again',
    ),
  );
  expect((await backend.getWorkflow(stored.id))?.name).toBe('Changed elsewhere');
});

it('gives a paired browser no project files', async () => {
  vi.spyOn(backendModule, 'pairedBrowser').mockReturnValue({
    device: 'Studio',
    invoke: vi.fn(),
  } as unknown as backendModule.PairedBrowser);
  await show(createEmptyWorkflow('Mine'));
  await user.click(screen.getByRole('button', { name: 'More workflow actions' }));
  expect(screen.getByRole('menuitem', { name: 'Import / Export' })).toBeVisible();
  expect(screen.queryByRole('menuitem', { name: /project folder/ })).toBeNull();
});
