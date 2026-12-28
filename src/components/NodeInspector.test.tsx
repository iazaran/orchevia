import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { NodeInspector } from './NodeInspector';
import { useAppStore } from '../store';
import { __setMockBackendForTests } from '../lib/backend';
import {
  createEmptyWorkflow,
  type NodeConfig,
  type Workflow,
  type WorkflowNode,
} from '../lib/workflow';
import { createDefaultProfile } from '../lib/agents';
import { withPrivacy } from '../lib/private-mode';
import { setUiMode } from '../lib/ui-mode';

afterEach(() => vi.restoreAllMocks());

it('persists node fields without blur and has no redundant Save node action', async () => {
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Inspector autosave');
  workflow.nodes.push({
    id: 'command',
    type: 'command',
    position: { x: 0, y: 0 },
    config: { executable: 'echo' },
  });
  const stored = await backend.saveWorkflow(workflow);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: 'command',
    selectedEdgeId: null,
    overlayRunId: null,
  });
  render(<NodeInspector />);
  fireEvent.change(screen.getByLabelText('Program'), { target: { value: 'git' } });
  await waitFor(async () =>
    expect(
      (await backend.getWorkflow(stored.id))?.definition.nodes.find(
        (n) => n.id === 'command',
      )?.config.executable,
    ).toBe('git'),
  );
  expect(screen.queryByRole('button', { name: 'Save node' })).not.toBeInTheDocument();
});

it('speaks of the names as the view shows them', async () => {
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Letters');
  workflow.nodes.push({
    id: 'write',
    type: 'agent',
    position: { x: 0, y: 0 },
    config: { prompt: 'Write' },
  });
  const stored = await backend.saveWorkflow(workflow);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: 'write',
    selectedEdgeId: null,
    overlayRunId: null,
  });
  render(<NodeInspector />);
  expect(screen.getByText(/The names in \{\{…\}\} become/)).toBeVisible();
  act(() => setUiMode('simple'));
  expect(screen.getByText(/The names in \[…\] become/)).toBeVisible();
  act(() => setUiMode('advanced'));
});

it('persists valid advanced condition edits before focus leaves the field', async () => {
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Condition autosave');
  workflow.nodes.push({
    id: 'condition',
    type: 'condition',
    position: { x: 0, y: 0 },
    config: {
      condition: {
        logic: 'or',
        clauses: [{ left: 'input.review', op: 'contains', right: 'P0' }],
      },
    },
  });
  const stored = await backend.saveWorkflow(workflow);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: 'condition',
    selectedEdgeId: null,
    overlayRunId: null,
  });
  render(<NodeInspector />);
  const text = screen.getByLabelText('Condition as text');
  fireEvent.change(text, { target: { value: 'input.review contains "P1"' } });
  await waitFor(async () =>
    expect(
      (await backend.getWorkflow(stored.id))?.definition.nodes.find(
        (n) => n.id === 'condition',
      )?.config.condition?.clauses[0]?.right,
    ).toBe('P1'),
  );
  expect(text).toBe(screen.getByLabelText('Condition as text'));
});

it('lets a condition accept only PASS or FAIL', async () => {
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Verdict');
  workflow.nodes.push({
    id: 'condition',
    type: 'condition',
    position: { x: 0, y: 0 },
    config: {
      condition: {
        logic: 'and',
        clauses: [{ left: 'input.review', op: 'contains', right: 'P0' }],
      },
    },
  });
  const stored = await backend.saveWorkflow(workflow);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: 'condition',
    selectedEdgeId: null,
    overlayRunId: null,
  });
  render(<NodeInspector />);
  fireEvent.change(screen.getByLabelText('How to compare'), {
    target: { value: 'verdictIs' },
  });
  const value = screen.getByLabelText('Answer');
  expect(value).toHaveValue('PASS');
  expect(value).toHaveAccessibleDescription(/stops\s+this step/);
  fireEvent.change(value, { target: { value: 'FAIL' } });
  const saved = async (): Promise<unknown> =>
    (await backend.getWorkflow(stored.id))?.definition.nodes.find(
      (n) => n.id === 'condition',
    )?.config.condition?.clauses[0];
  await waitFor(async () => {
    expect(await saved()).toEqual({
      left: 'input.review',
      op: 'equals',
      right: 'FAIL',
      strict: true,
    });
  });
});

it('offers a separate worktree once a workflow has a project folder', async () => {
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Worktrees'));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: null,
    selectedEdgeId: null,
    overlayRunId: null,
  });
  render(<NodeInspector />);
  const name = 'Let each run work in its own copy';
  expect(screen.queryByRole('checkbox', { name })).toBeNull();
  fireEvent.change(screen.getByLabelText('Folder it works in (optional)'), {
    target: { value: '/code/app' },
  });
  const box = screen.getByRole('checkbox', { name });
  expect(box).not.toBeChecked();
  expect(box).toHaveAccessibleDescription(/your files stay as they are/);
  const newest = { name: 'Start from the newest state on the server' };
  expect(screen.queryByRole('checkbox', newest)).toBeNull();
  const saved = async (): Promise<unknown> =>
    (await backend.getWorkflow(stored.id))?.definition.defaults;
  fireEvent.click(box);
  const own = { repoDir: '/code/app', worktree: true, language: 'automatic' };
  await waitFor(async () => expect(await saved()).toEqual(own));
  const fresh = screen.getByRole('checkbox', newest);
  expect(fresh).not.toBeChecked();
  expect(fresh).toHaveAccessibleDescription(/the run stops before its first step/);
  fireEvent.click(fresh);
  await waitFor(async () =>
    expect(await saved()).toEqual({ ...own, worktreeFresh: true }),
  );
  // Without a copy there is nothing that could start there.
  fireEvent.click(box);
  await waitFor(async () =>
    expect(await saved()).toEqual({ repoDir: '/code/app', language: 'automatic' }),
  );
  expect(screen.queryByRole('checkbox', newest)).toBeNull();
});

it('preserves edits made while detecting a workflow branch', async () => {
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Branch detection');
  workflow.defaults = { repoDir: '/repo' };
  const stored = await backend.saveWorkflow(workflow);
  let release: (branch: string) => void = () => {};
  vi.spyOn(backend, 'gitCurrentBranch').mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: null,
    selectedEdgeId: null,
    overlayRunId: null,
  });
  render(<NodeInspector />);
  fireEvent.click(screen.getByRole('button', { name: 'Take the current one' }));
  fireEvent.change(screen.getByLabelText('Name'), {
    target: { value: 'New name while detecting' },
  });
  release('feature');
  await waitFor(() =>
    expect(useAppStore.getState().workflows[0]?.definition.defaults?.branch).toBe(
      'feature',
    ),
  );
  expect(useAppStore.getState().workflows[0]?.definition.name).toBe(
    'New name while detecting',
  );
  await useAppStore.getState().saveActiveWorkflow();
});

it('keeps an incomplete advanced expression visible while its prior valid edit finishes saving', async () => {
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Incomplete expression');
  workflow.nodes.push({
    id: 'condition',
    type: 'condition',
    position: { x: 0, y: 0 },
    config: {
      condition: {
        logic: 'or',
        clauses: [{ left: 'input.review', op: 'contains', right: 'P0' }],
      },
    },
  });
  const stored = await backend.saveWorkflow(workflow);
  const save = backend.saveWorkflow.bind(backend);
  // A native Tauri response is a fresh JSON object.
  vi.spyOn(backend, 'saveWorkflow').mockImplementation(async (definition) =>
    structuredClone(await save(definition)),
  );
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: 'condition',
    selectedEdgeId: null,
    overlayRunId: null,
  });
  render(<NodeInspector />);
  const text = screen.getByLabelText('Condition as text');
  fireEvent.change(text, { target: { value: 'input.review contains "P1"' } });
  fireEvent.change(text, { target: { value: 'input.review contains "unfinished' } });
  await waitFor(() =>
    expect(useAppStore.getState().workflowSaveStates[stored.id]?.status).toBe('saved'),
  );
  expect(screen.getByLabelText('Condition as text')).toHaveValue(
    'input.review contains "unfinished',
  );
  // A half-typed expression stays quiet until the field is left.
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.blur(text);
  expect(screen.getByRole('alert')).toBeInTheDocument();
  expect(text).toHaveAttribute('aria-invalid', 'true');
  fireEvent.change(text, { target: { value: 'input.review contains "P2"' } });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(
    (await backend.getWorkflow(stored.id))?.definition.nodes.find(
      (n) => n.id === 'condition',
    )?.config.condition?.clauses[0]?.right,
  ).toBe('P1');
});

it('explains an unresolved imported role and removes it when a profile is selected', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const profile = await backend.saveAgentProfile({
    ...createDefaultProfile('codex'),
    name: 'My implementer',
    model: 'chosen-model',
    effort: 'high',
    role: 'implementation',
  });
  const workflow = createEmptyWorkflow('Imported');
  workflow.nodes.push({
    id: 'agent',
    type: 'agent',
    position: { x: 0, y: 0 },
    config: { agentRole: 'implementation', prompt: 'Implement' },
  });
  const stored = await backend.saveWorkflow(workflow);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: 'agent',
    selectedEdgeId: null,
    overlayRunId: null,
    profiles: [profile],
  });
  render(<NodeInspector />);
  expect(
    screen.getByText(/needs an AI agent for the role 'implementation'/),
  ).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Which AI does it?'), {
    target: { value: profile.id },
  });
  expect(
    screen.getByRole('option', { name: /My implementer.*Codex.*chosen-model.*High/ }),
  ).toBeInTheDocument();
  expect(screen.getByText(/^Codex.*chosen-model.*High/)).toBeInTheDocument();
  await waitFor(async () => {
    const config = (await backend.getWorkflow(stored.id))?.definition.nodes.find(
      (n) => n.id === 'agent',
    )?.config;
    expect(config?.agentProfileId).toBe(profile.id);
    expect(config?.agentRole).toBeUndefined();
    expect(
      (
        await backend.validateWorkflow((await backend.getWorkflow(stored.id))!.definition)
      ).some((i) => i.code === 'agent-role-unresolved'),
    ).toBe(false);
  });
});

it('shows the profile chosen from a template role default', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  await backend.saveAgentProfile({
    ...createDefaultProfile('codex'),
    name: 'Z reviewer',
    role: 'deepReview',
  });
  const expected = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    name: 'A reviewer',
    model: 'chosen-model',
    role: 'deepReview',
  });
  const template = await backend.importTemplate(
    JSON.stringify({
      version: 1,
      name: 'Portable review',
      nodes: [
        { key: 'start', type: 'start', config: {} },
        {
          key: 'review',
          type: 'agent',
          role: 'deepReview',
          config: { prompt: 'Review' },
        },
        { key: 'end', type: 'end', config: {} },
      ],
      edges: [
        { from: 'start', to: 'review' },
        { from: 'review', to: 'end' },
      ],
    }),
  );
  const preview = await backend.instantiateTemplate(template.id, false);
  const node = preview.workflow.nodes.find((n) => n.type === 'agent');
  expect(node?.config.agentProfileId).toBe(expected.id);
  const stored = await backend.saveWorkflow(preview.workflow);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: node?.id ?? null,
    selectedEdgeId: null,
    overlayRunId: null,
    profiles: await backend.listAgentProfiles(),
  });
  render(<NodeInspector />);
  expect(screen.getByLabelText('Which AI does it?')).toHaveValue(expected.id);
  expect(screen.getByText(/^Claude Code.*chosen-model/)).toBeInTheDocument();
});

it('edits optional session and bounded context settings without blur', async () => {
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Context inspector');
  workflow.nodes.push({
    id: 'agent',
    type: 'agent',
    position: { x: 0, y: 0 },
    config: { prompt: 'Task' },
  });
  const stored = await backend.saveWorkflow(workflow);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: 'agent',
    selectedEdgeId: null,
    overlayRunId: null,
    profiles: [],
  });
  render(<NodeInspector />);
  fireEvent.change(screen.getByLabelText('Keep one conversation (optional)'), {
    target: { value: 'dev' },
  });
  fireEvent.change(screen.getByLabelText('Start fresh after'), {
    target: { value: '3' },
  });
  fireEvent.click(
    screen.getByLabelText(
      `Result of ${workflow.nodes[0]!.label ?? workflow.nodes[0]!.id}`,
    ),
  );
  fireEvent.change(screen.getByLabelText('How much of these results, in characters'), {
    target: { value: '512' },
  });
  await waitFor(async () =>
    expect(
      (await backend.getWorkflow(stored.id))?.definition.nodes.find(
        (n) => n.id === 'agent',
      )?.config,
    ).toMatchObject({
      sessionGroup: 'dev',
      sessionMaxTurns: 3,
      contextRefs: [workflow.nodes[0]!.id],
      contextMaxChars: 512,
    }),
  );
  fireEvent.change(screen.getByLabelText('Keep one conversation (optional)'), {
    target: { value: '' },
  });
  await waitFor(async () =>
    expect(
      (await backend.getWorkflow(stored.id))?.definition.nodes.find(
        (n) => n.id === 'agent',
      )?.config.sessionMaxTurns,
    ).toBeUndefined(),
  );
});

it("lists only the selected step's own needs, inline", async () => {
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Setup');
  workflow.nodes.push(
    { id: 'cmd', type: 'command', position: { x: 0, y: 0 }, config: {} },
    {
      id: 'other',
      type: 'command',
      label: 'Other',
      position: { x: 0, y: 0 },
      config: {},
    },
  );
  const stored = await backend.saveWorkflow(workflow);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: 'cmd',
    selectedEdgeId: null,
    overlayRunId: null,
    validation: [
      {
        code: 'command-executable',
        message: 'Command node requires an executable.',
        severity: 'error',
        nodeId: 'cmd',
      },
      {
        code: 'command-executable',
        message: 'Other step message.',
        severity: 'error',
        nodeId: 'other',
      },
      { code: 'name', message: 'Workflow-wide.', severity: 'error' },
    ],
  });
  render(<NodeInspector />);
  const status = screen.getByText('To finish this step').closest('.notice');
  expect(status).toHaveTextContent('Command node requires an executable.');
  expect(status).not.toHaveTextContent('Other step message.');
  expect(status).not.toHaveTextContent('Workflow-wide.');
  // Inline guidance, never an alert while the step is being filled in.
  expect(screen.queryByRole('alert')).toBeNull();
});

it("keeps one condition's text error off another condition", () => {
  __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Two conditions');
  for (const id of ['first', 'second'])
    workflow.nodes.push({
      id,
      type: 'condition',
      position: { x: 0, y: 0 },
      config: {
        condition: {
          logic: 'or',
          clauses: [{ left: 'input.review', op: 'contains', right: 'P1' }],
        },
      },
    });
  useAppStore.setState({
    workflows: [
      {
        id: workflow.id,
        name: workflow.name,
        definition: workflow,
        createdAt: '2026-10-23T00:00:00Z',
        updatedAt: '2026-10-23T00:00:00Z',
      },
    ],
    activeWorkflowId: workflow.id,
    selectedNodeId: 'first',
    selectedEdgeId: null,
    overlayRunId: null,
    validation: [],
  });
  render(<NodeInspector />);
  const text = screen.getByLabelText('Condition as text');
  fireEvent.change(text, { target: { value: 'input.review contains "unfinished' } });
  fireEvent.blur(text);
  expect(screen.getByRole('alert')).toBeInTheDocument();
  act(() => useAppStore.setState({ selectedNodeId: 'second' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByLabelText('Condition as text')).not.toHaveAttribute(
    'aria-invalid',
    'true',
  );
});

it('renames a workflow input in place and never adds a duplicate name', async () => {
  const user = (await import('@testing-library/user-event')).default.setup();
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Inputs');
  workflow.inputs = [
    { name: 'input1', default: '' },
    { name: 'input2', default: '' },
  ];
  const stored = await backend.saveWorkflow(workflow);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: null,
    selectedEdgeId: null,
    overlayRunId: null,
  });
  render(<NodeInspector />);
  const names = (): HTMLInputElement[] =>
    screen.getAllByLabelText<HTMLInputElement>('Short name');
  const first = names()[0];
  if (first === undefined) throw new Error('missing input row');
  await user.clear(first);
  await user.type(first, 'ticket');
  // Still the same field, still focused, typed in full.
  expect(first).toHaveFocus();
  expect(first).toHaveValue('ticket');
  await user.click(screen.getByRole('button', { name: 'Remove ticket' }));
  await user.click(screen.getByRole('button', { name: '+ Ask for something' }));
  expect(names().map((input) => input.value)).toEqual(['input2', 'input3']);
  // On the way to another name both can be the same: only this row goes.
  await user.type(names()[1]!, '{Backspace}2');
  expect(names().map((input) => input.value)).toEqual(['input2', 'input2']);
  await user.click(screen.getAllByRole('button', { name: 'Remove input2' })[1]!);
  expect(names().map((input) => input.value)).toEqual(['input2']);
});

it('stores a time as whole seconds, in the unit that a person chose', async () => {
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Numbers');
  workflow.nodes.push({
    id: 'command',
    type: 'command',
    position: { x: 0, y: 0 },
    config: { executable: 'echo' },
  });
  const stored = await backend.saveWorkflow(workflow);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: 'command',
    selectedEdgeId: null,
    overlayRunId: null,
  });
  render(<NodeInspector />);
  const limit = screen.getByLabelText('Stop it after');
  const saved = (): number | undefined =>
    useAppStore
      .getState()
      .workflows.find((w) => w.id === stored.id)
      ?.definition.nodes.find((n) => n.id === 'command')?.config.timeoutSecs;
  // In minutes, because the usual time is 10 minutes.
  expect(limit).toHaveAttribute('placeholder', '10');
  fireEvent.change(limit, { target: { value: '1.5' } });
  expect(saved()).toBe(90);
  // Nothing outside of the limits reaches the workflow, and the form says so.
  for (const typed of ['-1', '721']) {
    fireEvent.change(limit, { target: { value: typed } });
    expect(saved()).toBe(90);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Choose a time from 1 second to 12 hours.',
    );
  }
  fireEvent.change(limit, { target: { value: '2' } });
  fireEvent.change(screen.getByLabelText('Stop it after: unit'), {
    target: { value: 'hours' },
  });
  expect(saved()).toBe(7200);
  expect(limit).toHaveValue(2);
  fireEvent.change(limit, { target: { value: '' } });
  expect(saved()).toBeUndefined();
});

it('switches a Command step between a command and a script file without losing anything', async () => {
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Script step');
  workflow.defaults = { repoDir: '/repo' };
  workflow.nodes.push({
    id: 'command',
    type: 'command',
    position: { x: 0, y: 0 },
    config: { executable: 'bash', args: ['scripts/ci.sh', '--fast'] },
  });
  const stored = await backend.saveWorkflow(workflow);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: 'command',
    selectedEdgeId: null,
    overlayRunId: null,
  });
  const config = (): NodeConfig | undefined =>
    useAppStore
      .getState()
      .workflows.find((w) => w.id === stored.id)
      ?.definition.nodes.find((n) => n.id === 'command')?.config;
  render(<NodeInspector />);
  fireEvent.click(screen.getByRole('radio', { name: 'Script file' }));
  // The interpreter's file becomes the script; its flags stay arguments.
  expect(config()).toEqual({
    executable: 'bash',
    scriptFile: 'scripts/ci.sh',
    args: ['--fast'],
  });
  expect(screen.getByLabelText('Script path')).toHaveValue('scripts/ci.sh');
  expect(screen.getByLabelText('Run with')).toHaveValue('bash');
  // The preview shows the real argv, resolved against the workflow folder.
  expect(await screen.findByText('bash /repo/scripts/ci.sh --fast')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Run with'), { target: { value: '' } });
  fireEvent.change(screen.getByLabelText('Script path'), {
    target: { value: 'tools/check.sh' },
  });
  expect(config()).toEqual({ scriptFile: 'tools/check.sh', args: ['--fast'] });
  expect(await screen.findByText('bash /repo/tools/check.sh --fast')).toBeInTheDocument();
  // Windows cannot place a path without its drive, and the engine refuses it.
  expect(screen.queryByText(/not a full path on Windows/)).toBeNull();
  const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
  fireEvent.change(screen.getByLabelText('Script path'), {
    target: { value: '/repo/tools/check.sh' },
  });
  expect(screen.getByText(/not a full path on Windows/)).toBeVisible();
  fireEvent.change(screen.getByLabelText('Script path'), {
    target: { value: 'tools/check.sh' },
  });
  expect(screen.queryByText(/not a full path on Windows/)).toBeNull();
  platform.mockRestore();
  // Back to a command: the same file still runs, as bash's first argument.
  fireEvent.click(screen.getByRole('radio', { name: 'Command' }));
  expect(config()).toEqual({ executable: 'bash', args: ['tools/check.sh', '--fast'] });
  expect(screen.getByLabelText('Program')).toHaveValue('bash');
});

it('keeps a non-interpreter command intact when switching to a script file', async () => {
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Script step');
  workflow.nodes.push({
    id: 'command',
    type: 'command',
    position: { x: 0, y: 0 },
    config: { executable: 'npm', args: ['test'] },
  });
  const stored = await backend.saveWorkflow(workflow);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: 'command',
    selectedEdgeId: null,
    overlayRunId: null,
  });
  render(<NodeInspector />);
  fireEvent.click(screen.getByRole('radio', { name: 'Script file' }));
  const node = useAppStore
    .getState()
    .workflows.find((w) => w.id === stored.id)
    ?.definition.nodes.find((n) => n.id === 'command');
  expect(node?.config).toEqual({ executable: 'npm', args: ['test'], scriptFile: '' });
  // Script mode with no path yet is a visible step to finish, not a silent default.
  expect(await screen.findByText('Choose the script file this step runs.')).toBeVisible();
  fireEvent.click(screen.getByRole('radio', { name: 'Command' }));
  expect(
    useAppStore
      .getState()
      .workflows.find((w) => w.id === stored.id)
      ?.definition.nodes.find((n) => n.id === 'command')?.config,
  ).toEqual({ executable: 'npm', args: ['test'] });
});

it('keeps a home-relative script in script mode and says why', async () => {
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Home script');
  workflow.nodes.push({
    id: 'command',
    type: 'command',
    position: { x: 0, y: 0 },
    config: { scriptFile: '~/bin/check.sh', args: ['--fast'] },
  });
  const stored = await backend.saveWorkflow(workflow);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: 'command',
    selectedEdgeId: null,
    overlayRunId: null,
  });
  render(<NodeInspector />);
  fireEvent.click(screen.getByRole('radio', { name: 'Command' }));
  const node = useAppStore
    .getState()
    .workflows.find((w) => w.id === stored.id)
    ?.definition.nodes.find((n) => n.id === 'command');
  // `bash ~/bin/check.sh` would look for a folder named `~`: nothing changes.
  expect(node?.config).toEqual({ scriptFile: '~/bin/check.sh', args: ['--fast'] });
  expect(screen.getByRole('radio', { name: 'Script file' })).toBeChecked();
  expect(screen.getByText(/cannot become a plain command/)).toBeVisible();
});

it('marks a step as publishing, and keeps GitHub writes publishing by default', async () => {
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Publishing');
  workflow.nodes.push(
    {
      id: 'push',
      type: 'command',
      position: { x: 0, y: 0 },
      config: { executable: 'git', args: ['push'] },
    },
    {
      id: 'pr',
      type: 'github',
      position: { x: 0, y: 0 },
      config: { githubOp: { op: 'createPr', title: 't', base: 'main', head: 'fix' } },
    },
  );
  const stored = await backend.saveWorkflow(workflow);
  const select = (id: string): void =>
    useAppStore.setState({
      workflows: useAppStore.getState().workflows.length
        ? useAppStore.getState().workflows
        : [stored],
      activeWorkflowId: stored.id,
      selectedNodeId: id,
      selectedEdgeId: null,
      overlayRunId: null,
    });
  const config = (id: string): NodeConfig | undefined =>
    useAppStore
      .getState()
      .workflows.find((w) => w.id === stored.id)
      ?.definition.nodes.find((n) => n.id === id)?.config;
  useAppStore.setState({ workflows: [stored] });
  select('push');
  const view = render(<NodeInspector />);
  const box = (): HTMLElement =>
    screen.getByRole('checkbox', { name: /This step publishes/ });
  expect(box()).not.toBeChecked();
  fireEvent.click(box());
  expect(config('push')?.publishes).toBe(true);
  fireEvent.click(box());
  expect(config('push')?.publishes).toBeUndefined();
  view.unmount();
  select('pr');
  render(<NodeInspector />);
  expect(box()).toBeChecked();
  fireEvent.click(box());
  expect(config('pr')?.publishes).toBe(false);
  fireEvent.click(box());
  expect(config('pr')?.publishes).toBeUndefined();
});

it('edits an input’s label, help text, value kind and choices', async () => {
  const user = (await import('@testing-library/user-event')).default.setup();
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Details');
  workflow.inputs = [{ name: 'tone', default: '' }];
  const stored = await backend.saveWorkflow(workflow);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: null,
    selectedEdgeId: null,
    overlayRunId: null,
    workspaceRoot: '/home/me/Documents/Orchevia',
  });
  render(<NodeInspector />);
  // No project folder: the workspace folder is named.
  expect(screen.getByTestId('workspace-hint')).toHaveTextContent(
    '/home/me/Documents/Orchevia/Details',
  );
  await user.click(screen.getByText('Details'));
  await user.type(screen.getByLabelText('Question'), 'Tone');
  await user.type(screen.getByLabelText('Help text'), 'How it should sound');
  await user.click(screen.getByLabelText('Needs an answer'));
  await user.selectOptions(screen.getByLabelText('Kind of answer'), 'long');
  const current = (): Record<string, unknown> | undefined =>
    useAppStore.getState().workflows.find((w) => w.id === stored.id)?.definition
      .inputs?.[0] as Record<string, unknown> | undefined;
  expect(current()).toMatchObject({
    name: 'tone',
    label: 'Tone',
    description: 'How it should sound',
    required: true,
    multiline: true,
  });
  // A file input drops long text, and takes no choices.
  await user.selectOptions(screen.getByLabelText('Kind of answer'), 'file');
  expect(current()).toMatchObject({ kind: 'file' });
  expect(current()).not.toHaveProperty('multiline');
  expect(
    screen.getByLabelText('Choices, one per line (empty: any answer)'),
  ).toBeDisabled();
  await user.selectOptions(screen.getByLabelText('Kind of answer'), 'text');
  expect(current()).not.toHaveProperty('kind');
  await user.type(
    screen.getByLabelText('Choices, one per line (empty: any answer)'),
    'Friendly{enter}Formal',
  );
  expect(current()?.options).toEqual(['Friendly', 'Formal']);
  expect(current()).not.toHaveProperty('multiline');
  expect(screen.getByLabelText('Kind of answer')).toBeDisabled();
  // An input saved with both a kind and choices can still be fixed here.
  const clash = useAppStore
    .getState()
    .workflows.find((w) => w.id === stored.id)?.definition;
  if (clash === undefined) throw new Error('workflow');
  act(() => {
    useAppStore.getState().updateActiveWorkflow({
      ...clash,
      inputs: [{ ...(clash.inputs?.[0] ?? { name: 'tone' }), kind: 'file' }],
    });
  });
  expect(
    screen.getByLabelText('Choices, one per line (empty: any answer)'),
  ).toBeEnabled();
  // Clearing the help text removes the field rather than saving a blank.
  await user.clear(screen.getByLabelText('Help text'));
  expect(current()).not.toHaveProperty('description');
});

it('edits the CI and issue GitHub operations', async () => {
  const user = (await import('@testing-library/user-event')).default.setup();
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('CI');
  workflow.nodes.push({
    id: 'gh',
    type: 'github',
    position: { x: 0, y: 0 },
    config: { githubOp: { op: 'prStatus' } },
  });
  const stored = await backend.saveWorkflow(workflow);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: 'gh',
    selectedEdgeId: null,
    overlayRunId: null,
  });
  render(<NodeInspector />);
  const op = (): unknown =>
    useAppStore.getState().workflows.find((w) => w.id === stored.id)?.definition.nodes[2]
      ?.config.githubOp;
  await user.selectOptions(screen.getByLabelText('What to do'), 'runWorkflow');
  expect(screen.getByText(/workflow_dispatch/)).toBeInTheDocument();
  await user.type(
    screen.getByLabelText('File or name of the GitHub workflow'),
    'build.yml',
  );
  await user.type(screen.getByLabelText(/Values for it/), 'track=internal');
  await user.type(screen.getByLabelText(/Save its files to/), 'artifacts');
  expect(op()).toEqual({
    op: 'runWorkflow',
    workflow: 'build.yml',
    inputs: { track: 'internal' },
    artifactsDir: 'artifacts',
  });
  await user.selectOptions(screen.getByLabelText('What to do'), 'waitChecks');
  expect(op()).toEqual({ op: 'waitChecks', number: 0 });
  expect(screen.getByText(/If one fails, the step fails/)).toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText('What to do'), 'issueDetails');
  expect(screen.getByText(/\{\{ticket\.title\}\}/)).toBeInTheDocument();
  // The steps around a review.
  await user.selectOptions(screen.getByLabelText('What to do'), 'pushBranch');
  expect(op()).toEqual({ op: 'pushBranch' });
  await user.click(screen.getByLabelText(/main branch of the project/));
  expect(op()).toEqual({ op: 'pushBranch', allowMain: true });
  await user.selectOptions(screen.getByLabelText('What to do'), 'askReview');
  await user.type(screen.getByLabelText('Who should review it'), 'ana, bob');
  await user.click(screen.getByLabelText(/reviewed an older commit/));
  expect(op()).toEqual({
    op: 'askReview',
    number: 0,
    reviewers: 'ana, bob',
    again: true,
  });
  await user.selectOptions(screen.getByLabelText('What to do'), 'waitReview');
  await user.type(screen.getByLabelText('Whose review'), 'coderabbitai');
  const goOn = screen.getByLabelText(/Go on when no review comes in time/);
  await user.click(goOn);
  expect(op()).toEqual({
    op: 'waitReview',
    number: 0,
    reviewer: 'coderabbitai',
    goOn: true,
  });
  await user.click(goOn);
  await user.clear(screen.getByLabelText('Whose review'));
  expect(op()).toEqual({ op: 'waitReview', number: 0 });
  await user.selectOptions(screen.getByLabelText('What to do'), 'answerConversations');
  await user.click(screen.getByLabelText(/Mark a conversation as solved/));
  expect(op()).toEqual({
    op: 'answerConversations',
    number: 0,
    answers: '',
    markSolved: true,
  });
});

it('sets the memory a workflow continues and lets an AI step leave it out', async () => {
  const backend = __setMockBackendForTests();
  const profile = await backend.saveAgentProfile(createDefaultProfile('claude'));
  const workflow = createEmptyWorkflow('Memory settings');
  workflow.defaults = { repoDir: '/repo' };
  workflow.nodes.push({
    id: 'agent',
    type: 'agent',
    position: { x: 0, y: 0 },
    config: { agentProfileId: profile.id, prompt: 'Plan' },
  });
  const stored = await backend.saveWorkflow(workflow);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: null,
    selectedEdgeId: null,
    overlayRunId: null,
    profiles: [profile],
  });
  const { rerender } = render(<NodeInspector />);
  const field = screen.getByLabelText('Memory (optional)');
  fireEvent.change(field, { target: { value: 'Epic {{input.epic}}' } });
  fireEvent.blur(field);
  await waitFor(async () =>
    expect((await backend.getWorkflow(stored.id))?.definition.defaults).toEqual({
      repoDir: '/repo',
      memory: 'Epic {{input.epic}}',
    }),
  );
  // A name that cannot be one is explained and never saved.
  fireEvent.change(field, { target: { value: 'x'.repeat(81) } });
  expect(screen.getByText(/at most 80 characters/)).toBeInTheDocument();
  fireEvent.blur(field);
  expect((await backend.getWorkflow(stored.id))?.definition.defaults?.memory).toBe(
    'Epic {{input.epic}}',
  );
  // It is not there in another workflow either.
  const other = await backend.saveWorkflow(createEmptyWorkflow('Another one'));
  act(() => {
    useAppStore.setState(({ workflows }) => ({
      workflows: [...workflows, other],
      activeWorkflowId: other.id,
    }));
  });
  expect(screen.getByLabelText('Memory (optional)')).toHaveValue('');
  act(() => {
    useAppStore.setState({ activeWorkflowId: stored.id });
  });

  act(() => {
    useAppStore.setState({ selectedNodeId: 'agent' });
  });
  rerender(<NodeInspector />);
  const include = screen.getByRole('checkbox', { name: 'Tell it what earlier runs did' });
  expect(include).toBeChecked();
  fireEvent.click(include);
  await waitFor(async () =>
    expect(
      (await backend.getWorkflow(stored.id))?.definition.nodes.find(
        (n) => n.id === 'agent',
      )?.config.includeMemory,
    ).toBe(false),
  );
});

it('builds a condition as a sentence, without a name to type', async () => {
  const user = (await import('@testing-library/user-event')).default.setup();
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Rooms');
  workflow.inputs = [{ name: 'site', label: 'Your website' }];
  workflow.nodes.push(
    {
      id: 'look',
      type: 'http',
      label: 'Open the page',
      position: { x: 0, y: 0 },
      config: {},
    },
    {
      id: 'which',
      type: 'condition',
      position: { x: 0, y: 0 },
      config: {
        condition: { logic: 'or', clauses: [{ left: '', op: 'contains', right: '' }] },
      },
    },
  );
  const stored = await backend.saveWorkflow(workflow);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: 'which',
    selectedEdgeId: null,
    overlayRunId: null,
  });
  render(<NodeInspector />);
  const saved = (): unknown =>
    useAppStore.getState().workflows[0]?.definition.nodes.find((n) => n.id === 'which')
      ?.config.condition;
  await user.selectOptions(
    screen.getByLabelText('What to look at'),
    'Result of “Open the page”',
  );
  // “is exactly” stays chosen while nothing is typed, though it is stored like “is empty”.
  await user.selectOptions(screen.getByLabelText('How to compare'), 'is exactly');
  expect(screen.getByLabelText('How to compare')).toHaveDisplayValue('is exactly');
  await user.type(screen.getByLabelText('Text or number'), 'sold out');
  await user.click(screen.getByRole('button', { name: '+ Check something else too' }));
  await user.selectOptions(screen.getByLabelText('How to compare 2'), 'is not empty');
  expect(screen.queryByLabelText('Text or number 2')).toBeNull();
  await user.selectOptions(screen.getByLabelText(/needs both/), 'and');
  expect(saved()).toEqual({
    logic: 'and',
    clauses: [
      { left: 'node.look.output', op: 'equals', right: 'sold out' },
      { left: 'node.look.output', op: 'notEquals', right: '' },
    ],
  });
  await user.click(screen.getByRole('button', { name: 'Remove check 1' }));
  expect(screen.getByLabelText('How to compare')).toHaveDisplayValue('is not empty');
  expect(screen.getByLabelText('Condition as text')).toHaveValue(
    'node.look.output != ""',
  );
});

it('tries a step again with a number and a time that a person chooses', async () => {
  const user = (await import('@testing-library/user-event')).default.setup();
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Again');
  workflow.nodes.push({
    id: 'cmd',
    type: 'command',
    position: { x: 0, y: 0 },
    config: { executable: 'echo' },
  });
  const stored = await backend.saveWorkflow(workflow);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: 'cmd',
    selectedEdgeId: null,
    overlayRunId: null,
  });
  render(<NodeInspector />);
  const retry = (): unknown =>
    useAppStore.getState().workflows[0]?.definition.nodes.find((n) => n.id === 'cmd')
      ?.config.retry;
  const box = screen.getByRole('checkbox', { name: /^Try again when it fails/ });
  await user.click(box);
  expect(screen.getByText('· set: try again')).toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText('Tries in all'), '5');
  fireEvent.change(screen.getByLabelText('Wait before the next try'), {
    target: { value: '30' },
  });
  expect(retry()).toEqual({ maxAttempts: 5, delayMs: 30_000, backoff: true });
  await user.click(box);
  expect(retry()).toBeUndefined();
});

/** Opens one step of a small workflow, and reads what is stored of it. */
async function openStep(
  type: WorkflowNode['type'],
  config: NodeConfig,
  more: Partial<Workflow> = {},
): Promise<() => NodeConfig | undefined> {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const workflow = { ...createEmptyWorkflow('One step'), ...more };
  workflow.nodes = [
    ...workflow.nodes,
    { id: 'one', type, position: { x: 0, y: 0 }, config },
  ];
  const stored = await backend.saveWorkflow(workflow);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: 'one',
    selectedEdgeId: null,
    overlayRunId: null,
  });
  render(<NodeInspector />);
  return () =>
    useAppStore.getState().workflows[0]?.definition.nodes.find((n) => n.id === 'one')
      ?.config;
}

it('takes back “only reads” when an app step does something else', async () => {
  const config = await openStep('mcp', {
    mcpServerId: 'jira',
    mcpTool: 'read_issue',
    onlyReads: true,
  });
  fireEvent.change(screen.getByLabelText('Name of its tool'), {
    target: { value: 'delete_issue' },
  });
  expect(config()).toEqual({ mcpServerId: 'jira', mcpTool: 'delete_issue' });
});

it('says when an AI does not take the folder of the step, and keeps it', async () => {
  const own = {
    ...createDefaultProfile('claude'),
    id: 'own',
    name: 'Bookkeeper',
    workingDirMode: 'profile' as const,
    workingDir: '/accounts',
  };
  useAppStore.setState({ profiles: [own] });
  const config = await openStep('agent', {
    prompt: 'Look',
    agentProfileId: 'own',
    workingDir: '/tmp/try',
  });
  const folder = screen.getByLabelText('Folder it works in (optional)');
  expect(folder).toBeDisabled();
  expect(folder).toHaveValue('/tmp/try');
  expect(
    screen.getByText(/Bookkeeper always works in its own folder, \/accounts/),
  ).toBeInTheDocument();
  expect(config()?.workingDir).toBe('/tmp/try');
  act(() => useAppStore.setState({ profiles: [{ ...own, workingDirMode: 'node' }] }));
  expect(folder).toBeEnabled();
  act(() => useAppStore.setState({ profiles: [] }));
});

it('shows a folder that an imported file step has for itself', async () => {
  const config = await openStep('file', {
    file: { action: 'save', path: 'report.csv', text: 'x', replace: true },
    workingDir: '/accounts',
  });
  expect(screen.getByText('/accounts')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Use the folder of the workflow' }));
  expect(config()).not.toHaveProperty('workingDir');
  expect(screen.queryByText('/accounts')).toBeNull();
});

it('shows the stored comparison again after undo', async () => {
  await openStep('condition', {
    condition: { logic: 'and', clauses: [{ left: 'input.a', op: 'equals', right: '' }] },
  });
  const how = screen.getByLabelText('How to compare');
  expect(how).toHaveDisplayValue('is empty');
  fireEvent.change(how, { target: { value: 'isNotEmpty' } });
  expect(how).toHaveDisplayValue('is not empty');
  act(() => useAppStore.getState().undoWorkflow());
  expect(how).toHaveDisplayValue('is empty');
});

it('names the way of a connection by what it means, and leaves its label', async () => {
  const label = (): string | undefined =>
    useAppStore.getState().workflows[0]?.definition.edges[0]?.label;
  await openStep(
    'condition',
    { condition: { logic: 'and', clauses: [] } },
    { edges: [{ id: 'way', source: 'one', target: 'end', label: 'No' }] },
  );
  act(() => useAppStore.setState({ selectedNodeId: null, selectedEdgeId: 'way' }));
  const way = screen.getByLabelText('When does it go this way?');
  expect(way).toHaveDisplayValue('When the answer is no');
  expect(label()).toBe('No');
  fireEvent.change(way, { target: { value: 'failure' } });
  expect(way).toHaveDisplayValue('If there is no answer');
  expect(label()).toBe('failure');
});

it('keeps a pause of less than a second exact', async () => {
  const config = await openStep('command', {
    executable: 'echo',
    retry: { maxAttempts: 2, delayMs: 250 },
  });
  const wait = screen.getByLabelText('Wait before the next try');
  expect(wait).toHaveValue(0.25);
  expect(screen.getByLabelText('Wait before the next try: unit')).toHaveValue('seconds');
  fireEvent.change(wait, { target: { value: '0.7' } });
  expect(config()?.retry).toEqual({ maxAttempts: 2, delayMs: 700 });
});

it('names only a question that was just made after its words', async () => {
  await openStep(
    'command',
    { executable: 'echo' },
    {
      inputs: [{ name: 'input1', label: 'Customer', default: 'Ana' }],
    },
  );
  act(() => useAppStore.setState({ selectedNodeId: null }));
  const names = (): string[] | undefined =>
    useAppStore.getState().workflows[0]?.definition.inputs?.map(({ name }) => name);
  fireEvent.blur(screen.getByLabelText('Question'));
  expect(names()).toEqual(['input1']);
  expect(screen.getByText(/· usual answer/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '+ Ask for something' }));
  const made = screen.getAllByLabelText('Question')[1]!;
  fireEvent.change(made, { target: { value: 'Which room?' } });
  fireEvent.blur(made);
  expect(names()).toEqual(['input1', 'whichRoom']);
});

it('names the choice for what may leave, and lets a person vouch for a program', async () => {
  const backend = __setMockBackendForTests();
  const workflow = withPrivacy(createEmptyWorkflow('Stays here'), { mayLeave: 'local' });
  workflow.nodes.push({
    id: 'tidy',
    type: 'command',
    label: 'Tidy',
    position: { x: 0, y: 0 },
    config: { executable: 'my-tool' },
  });
  const stored = await backend.saveWorkflow(workflow);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: 'tidy',
    selectedEdgeId: null,
    overlayRunId: null,
  });
  render(<NodeInspector />);
  expect(screen.getByText(/this step does not start/)).toHaveTextContent(
    'With “Nothing leaves this computer” this step does not start. Orchevia cannot see whether the program of this step uses the internet.',
  );
  fireEvent.click(
    screen.getByRole('checkbox', { name: /This step stays on this computer/ }),
  );
  await waitFor(() => expect(screen.queryByText(/this step does not start/)).toBeNull());
  await waitFor(async () =>
    expect(
      (await backend.getWorkflow(stored.id))?.definition.nodes.find(
        (n) => n.id === 'tidy',
      )?.config.staysLocal,
    ).toBe(true),
  );
  // Another program is another promise.
  fireEvent.change(screen.getByLabelText('Program'), { target: { value: 'curl' } });
  expect(await screen.findByText(/this step does not start/)).toBeVisible();
});
