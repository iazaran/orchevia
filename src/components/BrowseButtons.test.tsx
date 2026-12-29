/**
 * Nobody should have to write the path of a file or a folder by hand: each place
 * that asks for one has a button that opens the window for files.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDefaultProfile } from '../lib/agents';
import { __setMockBackendForTests } from '../lib/backend';
import { BUSINESS_APPS } from '../lib/business-apps';
import { MCP_PRESETS, type McpServerConfig } from '../lib/integrations';
import { taskOf } from '../lib/repeated-work';
import {
  createEmptyWorkflow,
  inputFiles,
  type NodeConfig,
  type WorkflowNode,
} from '../lib/workflow';
import { useAppStore } from '../store';
import { AppFieldRow } from './AppFields';
import { DoAgain } from './DoAgain';
import { McpEditor } from './EnvironmentView';
import { setUiMode } from '../lib/ui-mode';
import { ConfirmHost } from './ConfirmDialog';
import { HomeView } from './HomeView';
import { NodeInspector } from './NodeInspector';

const pick = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: pick }));

beforeEach(() => {
  localStorage.clear();
  pick.mockReset();
  Object.assign(window, { __TAURI_INTERNALS__: {} });
});
afterEach(() => {
  vi.restoreAllMocks();
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

const button = (name: string | RegExp): HTMLElement =>
  screen.getByRole('button', { name });

async function openStep(
  type: WorkflowNode['type'],
  config: NodeConfig,
  folder?: string,
): Promise<() => NodeConfig> {
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Paths');
  if (folder !== undefined) workflow.defaults = { repoDir: folder };
  workflow.nodes.push({ id: 'step', type, position: { x: 0, y: 0 }, config });
  const stored = await backend.saveWorkflow(workflow);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: 'step',
    selectedEdgeId: null,
    overlayRunId: null,
  });
  render(<NodeInspector />);
  return () =>
    useAppStore
      .getState()
      .workflows[0]?.definition.nodes.find((node) => node.id === 'step')?.config ?? {};
}

it('has one for each file and folder that a business app asks for', async () => {
  const fields = BUSINESS_APPS.flatMap((app) => app.actions)
    .flatMap((action) => action.fields)
    .filter((field) => field.type === 'file' || field.type === 'folder');
  expect(fields.length).toBeGreaterThan(5);
  for (const field of fields) {
    const changed = vi.fn();
    pick.mockResolvedValueOnce('/home/me/chosen');
    const { unmount } = render(
      <AppFieldRow
        field={field}
        value=""
        workflow={createEmptyWorkflow('One')}
        nodeId="step"
        onChange={changed}
      />,
    );
    fireEvent.click(button(`Browse for ${field.label}`));
    await waitFor(() => expect(changed).toHaveBeenCalledWith('/home/me/chosen'));
    expect(pick).toHaveBeenLastCalledWith(
      expect.objectContaining({ directory: field.type === 'folder' }),
    );
    unmount();
  }
});

it('has one for each ready setup that works in a folder or with a file', async () => {
  const presets = MCP_PRESETS.filter((one) => one.placeholder?.startsWith('/path/to/'));
  expect(presets.length).toBeGreaterThan(2);
  for (const preset of presets) {
    const saved = vi.fn<(server: McpServerConfig) => void>();
    const { command, args, name } = preset;
    const { unmount } = render(
      <McpEditor
        initial={{ id: 'one', name, command, args, enabled: true }}
        servers={[]}
        onCancel={vi.fn()}
        onSave={saved}
      />,
    );
    pick.mockResolvedValueOnce('/home/me/chosen');
    fireEvent.click(button('Browse…'));
    const field = screen.getByLabelText(
      /^The (file that it uses|folder that it may use)/,
    );
    await waitFor(() => expect(field).toHaveValue('/home/me/chosen'));
    fireEvent.click(button('Save app'));
    const got = saved.mock.calls[0]?.[0].args;
    expect(got, preset.name).toContain('/home/me/chosen');
    expect(got).not.toContain(preset.placeholder);
    unmount();
  }
});

it('adds files and folders of the project to a step that marks them', async () => {
  const config = await openStep(
    'git',
    { gitOp: { op: 'stage', paths: ['README.md'] } },
    '/home/me/shop',
  );
  pick.mockResolvedValueOnce(['/home/me/shop/src/a.ts', '/home/me/shop/README.md']);
  fireEvent.click(button('Add files…'));
  await waitFor(() =>
    expect(config().gitOp).toEqual({ op: 'stage', paths: ['README.md', 'src/a.ts'] }),
  );
  pick.mockResolvedValueOnce('/home/me/shop/docs');
  fireEvent.click(button('Add a folder…'));
  await waitFor(() =>
    expect(config().gitOp).toEqual({
      op: 'stage',
      paths: ['README.md', 'src/a.ts', 'docs'],
    }),
  );
  // Git would take `notes.txt` for this name.
  pick.mockResolvedValueOnce(['/home/me/shop/:(literal)notes.txt']);
  fireEvent.click(button('Add files…'));
  await waitFor(() =>
    expect(config().gitOp).toMatchObject({
      paths: ['README.md', 'src/a.ts', 'docs', ':(literal):(literal)notes.txt'],
    }),
  );
  // Each has a line of its own, which has no space around it.
  const before = config().gitOp;
  for (const name of [' notes.txt', 'notes.txt ', 'notes.txt\nplan.txt']) {
    pick.mockResolvedValueOnce([`/home/me/shop/${name}`]);
    fireEvent.click(button('Add files…'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Rename it');
    expect(config().gitOp).toEqual(before);
  }
  // Brackets are no problem here: Git takes this file and no other.
  pick.mockResolvedValueOnce(['/home/me/shop/app/[id].tsx']);
  fireEvent.click(button('Add files…'));
  await waitFor(() =>
    expect(config().gitOp).toMatchObject({
      paths: expect.arrayContaining([':(literal)app/[id].tsx']) as string[],
    }),
  );
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps the name of a new copy when its place is chosen', async () => {
  const config = await openStep('git', {
    gitOp: { op: 'worktreeAdd', path: '/tmp/wt-7' },
  });
  pick.mockResolvedValueOnce('/home/me/copies');
  fireEvent.click(button('Browse for Folder for the copy'));
  await waitFor(() =>
    expect(config().gitOp).toEqual({ op: 'worktreeAdd', path: '/home/me/copies/wt-7' }),
  );
});

it('has one for the program of a command', async () => {
  const config = await openStep('command', { executable: 'git' });
  pick.mockResolvedValueOnce('/opt/tool');
  fireEvent.click(button('Browse for the program'));
  await waitFor(() => expect(config().executable).toBe('/opt/tool'));
});

function openMeetingExample(): {
  add: () => void;
  box: HTMLTextAreaElement;
  draft: string;
  backend: ReturnType<typeof __setMockBackendForTests>;
} {
  const backend = __setMockBackendForTests();
  setUiMode('simple');
  useAppStore.setState({
    view: 'home',
    pendingIntent: null,
    workflows: [],
    runs: [],
    profiles: [],
    homeTask: '',
    homeFiles: [],
  });
  render(
    <>
      <HomeView />
      <ConfirmHost />
    </>,
  );
  const box = screen.getByLabelText<HTMLTextAreaElement>('Describe what you want done');
  const add = (): void => {
    pick.mockResolvedValueOnce(['/home/me/notes.txt']);
    fireEvent.click(button('Add files for the task'));
  };
  fireEvent.click(button('Turn meeting notes into actions'));
  const draft = box.value;
  expect(draft).toContain('summer fair');
  return { add, box, draft, backend };
}

it('keeps real files separate from made-up task details in either order', async () => {
  const { add, box, draft, backend } = openMeetingExample();
  add();
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(box).toHaveValue(draft);
  expect(useAppStore.getState().homeFiles).toEqual([]);
  // Undoing an edit leaves the same fictional details in the box.
  fireEvent.change(box, { target: { value: draft + 'x' } });
  fireEvent.change(box, { target: { value: draft } });
  add();
  fireEvent.click(await screen.findByRole('button', { name: 'Use my files' }));
  await waitFor(() =>
    expect(useAppStore.getState().homeFiles).toEqual(['/home/me/notes.txt']),
  );
  expect(box.value).toContain('meeting notes');
  expect(box.value).not.toContain('summer fair');
  // Restoring the same sample after confirmation still needs a choice.
  fireEvent.change(box, { target: { value: draft } });
  fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(useAppStore.getState().pendingIntent).toBeNull();
  expect(box).toHaveValue(draft);
  fireEvent.change(box, { target: { value: '' } });
  fireEvent.click(button('Turn meeting notes into actions'));
  expect(box.value).toContain('meeting notes');
  expect(box.value).not.toContain('summer fair');
  expect(useAppStore.getState().homeFiles).toEqual(['/home/me/notes.txt']);
  expect(await backend.listRuns()).toEqual([]);
});

it('checks again before starting or drafting if undo restored the sample after adding files', async () => {
  const { add, box, draft, backend } = openMeetingExample();
  fireEvent.change(box, { target: { value: 'Summarize my own notes' } });
  add();
  const files = ['/home/me/notes.txt'];
  await waitFor(() => expect(useAppStore.getState().homeFiles).toEqual(files));
  fireEvent.change(box, { target: { value: draft } });
  fireEvent.click(button('Do it now'));
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(box).toHaveValue(draft);
  expect(useAppStore.getState().homeFiles).toEqual(files);
  fireEvent.click(button('Draft a workflow'));
  fireEvent.click(await screen.findByRole('button', { name: 'Use my files' }));
  await waitFor(() => expect(box.value).not.toContain('summer fair'));
  expect(box.value).toContain('meeting notes');
  expect(useAppStore.getState()).toMatchObject({
    view: 'home',
    homeFiles: files,
    pendingIntent: null,
  });
  expect(await backend.listRuns()).toEqual([]);
});

it('takes files with a task on Home, and keeps them for the next time', async () => {
  const backend = __setMockBackendForTests();
  const writer = await backend.saveAgentProfile(createDefaultProfile('claude'));
  vi.spyOn(backend, 'roleMapDefault').mockResolvedValue({ generalPurpose: writer.id });
  useAppStore.setState({
    view: 'home',
    workflows: [],
    runs: [],
    profiles: [writer],
    homeTask: 'Write what these say in one line',
    homeFiles: [],
  });
  const { unmount } = render(<HomeView />);
  pick.mockResolvedValueOnce(['/home/me/a, b.pdf', '/home/me/c.pdf']);
  fireEvent.click(await screen.findByRole('button', { name: 'Add files for the task' }));
  const list = await screen.findByRole('list', { name: 'Files for the task' });
  expect(within(list).getAllByRole('listitem')).toHaveLength(2);
  // This AI could not be allowed to read this one alone.
  pick.mockResolvedValueOnce(['/home/me/photo [1].jpg']);
  fireEvent.click(button('Add files for the task'));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The name “photo [1].jpg” has “[” in it',
  );
  expect(within(list).getAllByRole('listitem')).toHaveLength(2);
  fireEvent.click(button('Do it now'));
  await waitFor(() => expect(useAppStore.getState().homeFiles).toEqual([]));

  const [run] = await backend.listRuns();
  const workflow = run && (await backend.getRunWorkflow(run.id));
  if (!run || !workflow) throw new Error('fixture');
  expect(taskOf(workflow)).toMatchObject({
    prompt: 'Write what these say in one line',
    files: ['/home/me/a, b.pdf', '/home/me/c.pdf'],
  });
  const agent = workflow.nodes.find((node) => node.type === 'agent');
  expect(agent?.config.prompt).toContain('{{input.files}}');
  unmount();

  // It can be kept with one file less.
  render(<DoAgain run={run} workflow={workflow} />);
  fireEvent.click(button('Let it repeat'));
  fireEvent.click(button('Remove c.pdf'));
  fireEvent.click(screen.getByRole('radio', { name: /^Every day at/ }));
  fireEvent.click(button('Create and set the start'));
  await waitFor(async () =>
    expect(await backend.getWorkflow(run.workflowId)).not.toBeNull(),
  );
  const kept = await backend.getWorkflow(run.workflowId);
  const [input] = kept?.definition.inputs ?? [];
  expect(input).toMatchObject({ kind: 'files' });
  expect(inputFiles(input?.default ?? '')).toEqual(['/home/me/a, b.pdf']);
});

it('says so when the chosen AI cannot open files', async () => {
  const backend = __setMockBackendForTests();
  const plain = await backend.saveAgentProfile({
    ...createDefaultProfile('direct'),
    name: 'Only words',
    model: 'small',
    connection: { service: 'ollama', files: 'none' },
  });
  useAppStore.setState({
    view: 'home',
    workflows: [],
    runs: [],
    profiles: [plain],
    homeTask: 'Read this',
    homeFiles: ['/home/me/a.pdf'],
  });
  render(<HomeView />);
  expect(await screen.findByText(/Only words cannot open files/)).toBeVisible();
});

it('has one wherever an example of a path is shown', () => {
  const folder = 'src/components';
  const shown = readdirSync(folder)
    .filter((name) => name.endsWith('.tsx') && !name.includes('.test.'))
    .map((name) => [name, readFileSync(`${folder}/${name}`, 'utf8')] as const)
    .filter(([, text]) => /placeholder=(\{.*examplePath\(|"(~?\/|[A-Z]:)\w)/.test(text));
  expect(shown.length).toBeGreaterThan(1);
  for (const [name, text] of shown)
    expect(text, name).toMatch(/BrowseButton|DirPicker|FilesField/);
});
