import { codexTool } from '../test/cli-models';
import { afterEach, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openBuilder } from './BuildWithAi';
import { HomeView } from './HomeView';
import { WorkflowsView } from './WorkflowsView';
import { ConfirmHost } from './ConfirmDialog';
import { __setMockBackendForTests } from '../lib/backend';
import {
  createEmptyWorkflow,
  SETUP_ISSUE_CODES,
  type ValidationIssue,
  type Workflow,
  type WorkflowNode,
} from '../lib/workflow';
import { createDefaultProfile } from '../lib/agents';
import type { GenerationPreview } from '../lib/generation';
import { setUiMode } from '../lib/ui-mode';
import { useAppStore } from '../store';

// Detected tools stay in the shared store and change which helpers are offered.
afterEach(() => useAppStore.setState({ tools: [] }));
vi.mock('./WorkflowCanvas', () => ({ WorkflowCanvas: () => null }));
vi.mock('./NodeInspector', () => ({ NodeInspector: () => null }));

it('opens Generate directly from the Simple toolbar and keeps the draft on switching views', async () => {
  __setMockBackendForTests();
  setUiMode('simple');
  useAppStore.setState({
    workflows: [],
    activeWorkflowId: null,
    profiles: [createDefaultProfile('codex')],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
  });
  const user = userEvent.setup();
  try {
    render(<WorkflowsView />);
    await user.click(screen.getByRole('button', { name: '✦ Build with AI' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Build with AI' }));
    const box = dialog.getByLabelText('Describe your work in your own words');
    await user.type(box, 'Check my tasks');
    act(() => setUiMode('advanced'));
    expect(screen.getByLabelText('Describe your work in your own words')).toHaveValue(
      'Check my tasks',
    );
  } finally {
    act(() => setUiMode('advanced'));
  }
});

it('keeps the generator heading, close and submit controls outside the request scroll area', async () => {
  localStorage.clear();
  __setMockBackendForTests();
  useAppStore.setState({
    workflows: [],
    activeWorkflowId: null,
    profiles: [createDefaultProfile('codex')],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
  });
  const user = userEvent.setup();
  render(<WorkflowsView />);
  await user.click(screen.getByRole('button', { name: '✦ Build with AI' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Build with AI' }));
  const input = dialog.getByLabelText('Describe your work in your own words');
  const fields = input.closest('.modal-body');
  expect(fields).not.toBeNull();
  expect(fields).not.toContainElement(
    dialog.getByRole('heading', { name: 'Build with AI' }),
  );
  expect(fields).not.toContainElement(
    dialog.getByRole('button', { name: 'Close generator' }),
  );
  expect(fields).not.toContainElement(dialog.getByRole('button', { name: '✦ Build it' }));
  expect(input).toHaveFocus();
});

it('waits for the first look at the installed tools before generating', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const generate = vi.spyOn(backend, 'generateWorkflow');
  const create = vi.spyOn(backend, 'saveAgentProfile');
  const before = useAppStore.getState();
  useAppStore.setState({
    workflows: [],
    activeWorkflowId: null,
    profiles: [],
    tools: [],
    toolsChecked: false,
    overlayRunId: null,
  });
  render(<WorkflowsView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Build with AI/ }));
  const dialog = within(screen.getByRole('dialog', { name: 'Build with AI' }));
  expect(dialog.getByText('Checking which AI tools are installed…')).toBeVisible();
  expect(
    dialog.queryByText('The program of this AI is not on this computer.'),
  ).toBeNull();
  expect(dialog.getByRole('button', { name: '✦ Build it' })).toBeDisabled();
  // The same goes for a helper that exists already.
  const helper = {
    ...createDefaultProfile('claude'),
    role: 'workflowGenerator' as const,
  };
  act(() => useAppStore.setState({ profiles: [helper] }));
  expect(dialog.getByRole('button', { name: '✦ Build it' })).toBeDisabled();
  act(() => useAppStore.setState({ profiles: [] }));
  // Finding none ends the wait and explains what is missing.
  act(() => useAppStore.setState({ toolsChecked: true }));
  expect(dialog.queryByText('Checking which AI tools are installed…')).toBeNull();
  expect(generate).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
  act(() => useAppStore.setState({ tools: before.tools }));
});

it('binds newly created role profiles before accepting a generated workflow', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const generator = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    role: 'workflowGenerator',
  });
  const workflow = createEmptyWorkflow('Generated with new role');
  workflow.nodes.push({
    id: 'implement',
    type: 'agent',
    position: { x: 0, y: 100 },
    config: { agentRole: 'implementation', prompt: 'Implement the goal' },
  });
  workflow.nodes.push({
    id: 'tell',
    type: 'message',
    label: 'Tell me',
    position: { x: 0, y: 200 },
    config: { subject: 'Done', message: '{{node.implement.output}}', sendTo: 'inbox' },
  });
  vi.spyOn(backend, 'generateWorkflow').mockResolvedValue({
    generationId: 'generation-new-role',
    proposalName: workflow.name,
    explanation: '',
    workflow,
    issues: [],
    unavailable: [],
    riskLabels: [],
    riskyNodes: [],
    blocking: ["No AI does the work 'implementation' yet."],
    repairs: [],
    setupNeeded: [],
    unmappedRoles: ['implementation'],
  });
  useAppStore.setState({
    workflows: [],
    activeWorkflowId: null,
    profiles: [generator],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
  });
  render(<WorkflowsView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Build with AI/ }));
  await user.type(
    screen.getByLabelText('Describe your work in your own words'),
    'Implement a feature',
  );
  await user.click(
    within(screen.getByRole('dialog', { name: 'Build with AI' })).getByRole('button', {
      name: '✦ Build it',
    }),
  );
  const steps = await screen.findByText('Steps (2)');
  expect(steps.closest('details')).toHaveAttribute('open');
  // The result of a step has its name here, and not its place in the file.
  expect(screen.getByText(/^To your Inbox: Result of “.+”$/)).toBeVisible();
  await user.click(steps);
  expect(steps.closest('details')).not.toHaveAttribute('open');
  const exactDraft = screen.getByText('The exact draft (JSON)');
  expect(exactDraft.closest('details')).not.toHaveAttribute('open');
  await user.click(exactDraft);
  expect(screen.getByText(/"prompt": "Implement the goal"/)).toBeVisible();
  expect(await backend.getWorkflow(workflow.id)).toBeNull();
  await user.click(await screen.findByRole('button', { name: 'Add one AI and use it' }));
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: 'Build with AI' })).toBeNull(),
  );
  const accepted = await backend.getWorkflow(workflow.id);
  const node = accepted?.definition.nodes.find((n) => n.id === 'implement');
  const profile = (await backend.listAgentProfiles()).find(
    (p) => p.role === 'implementation',
  );
  expect(profile).toBeDefined();
  expect(node?.config.agentProfileId).toBe(profile?.id);
  expect(node?.config.agentRole).toBeUndefined();
  expect(workflow.nodes.find((n) => n.id === 'implement')?.config.agentRole).toBe(
    'implementation',
  );
});

it('keeps repair reachable, shows progress and caps repair attempts', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const generator = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    role: 'workflowGenerator',
  });
  const workflow = createEmptyWorkflow('Review draft');
  const blocked: GenerationPreview = {
    generationId: 'blocked',
    proposalName: workflow.name,
    explanation: '',
    workflow,
    issues: [],
    unavailable: [],
    riskLabels: [],
    riskyNodes: [],
    blocking: ['A command is incomplete.'],
    repairs: [],
    setupNeeded: [],
    unmappedRoles: [],
  };
  let finishRepair: (() => void) | undefined;
  const repaired = new Promise<GenerationPreview>((resolve) => {
    finishRepair = () => resolve({ ...blocked, generationId: 'repaired', blocking: [] });
  });
  const generate = vi
    .spyOn(backend, 'generateWorkflow')
    .mockResolvedValueOnce(blocked)
    .mockReturnValueOnce(repaired)
    .mockResolvedValue(blocked);
  useAppStore.setState({
    workflows: [],
    activeWorkflowId: null,
    profiles: [generator],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
  });
  render(<WorkflowsView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Build with AI/ }));
  const dialog = screen.getByRole('dialog', { name: 'Build with AI' });
  await user.type(
    within(dialog).getByLabelText('Describe your work in your own words'),
    'Draft a plan',
  );
  await user.click(within(dialog).getByRole('button', { name: '✦ Build it' }));
  const repair = await within(dialog).findByRole('button', {
    name: 'Ask the AI to fix it',
  });
  const details = within(dialog).getByRole('region', { name: 'About the draft' });
  expect(details).not.toContainElement(repair);
  expect(within(dialog).getByRole('button', { name: 'Use this draft' })).toBeDisabled();
  await user.type(
    within(details).getByLabelText(
      'What should be different? (goes to the AI with the problems)',
    ),
    'Use echo',
  );
  await user.click(repair);
  expect(within(dialog).getByText(/Drafting your workflow/)).toBeVisible();
  expect(within(dialog).queryByRole('button', { name: 'Use this draft' })).toBeNull();
  expect(generate).toHaveBeenLastCalledWith(
    generator.id,
    expect.stringMatching(/A command is incomplete\.[\s\S]*User guidance: Use echo/),
    {},
    undefined,
    expect.any(Object),
    // The ready actions of apps that possibly fit.
    expect.any(Array),
  );
  await act(async () => {
    finishRepair?.();
    await repaired;
  });
  expect(
    await within(dialog).findByRole('button', { name: 'Use this draft' }),
  ).toBeEnabled();
  await user.click(within(dialog).getByRole('button', { name: 'Retry' }));
  for (const name of [
    'Ask the AI to fix it',
    'Ask the AI to fix it (try 2 of 3)',
    'Ask the AI to fix it (try 3 of 3)',
  ]) {
    await user.click(await within(dialog).findByRole('button', { name }));
  }
  expect(
    await within(dialog).findByRole('button', { name: 'No more tries' }),
  ).toBeDisabled();
  expect(within(dialog).getByRole('button', { name: 'Retry' })).toBeEnabled();
  expect(await backend.getWorkflow(workflow.id)).toBeNull();
});

it('keeps the draft from before when a new try fails', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const generator = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    role: 'workflowGenerator',
  });
  const workflow = createEmptyWorkflow('Good draft');
  const blocked: GenerationPreview = {
    generationId: 'good',
    proposalName: workflow.name,
    explanation: '',
    workflow,
    issues: [],
    unavailable: [],
    riskLabels: [],
    riskyNodes: [],
    blocking: ['A command is incomplete.'],
    repairs: [],
    setupNeeded: [],
    unmappedRoles: [],
  };
  const generate = vi
    .spyOn(backend, 'generateWorkflow')
    .mockResolvedValueOnce(blocked)
    .mockRejectedValue(new Error('You reached the limit of your plan.'));
  useAppStore.setState({
    workflows: [],
    activeWorkflowId: null,
    profiles: [generator],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
    toolsChecked: true,
  });
  render(<WorkflowsView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Build with AI/ }));
  const dialog = screen.getByRole('dialog', { name: 'Build with AI' });
  await user.type(
    within(dialog).getByLabelText('Describe your work in your own words'),
    'Draft a plan',
  );
  await user.click(within(dialog).getByRole('button', { name: '✦ Build it' }));
  const hint = 'What should be different? (goes to the AI with the problems)';
  await user.type(await within(dialog).findByLabelText(hint), 'Use echo');
  for (const name of ['Ask the AI to fix it', 'Retry']) {
    await user.click(within(dialog).getByRole('button', { name }));
    expect(
      await within(dialog).findByText(/you still have the draft from before.*limit/),
    ).toBeVisible();
    expect(
      within(dialog).getByRole('heading', { name: 'Draft: Good draft' }),
    ).toBeVisible();
    expect(within(dialog).getByLabelText(hint)).toHaveValue('Use echo');
    // The try that failed does not count, and is no problem of this draft.
    expect(
      within(dialog).getByRole('button', { name: 'Ask the AI to fix it' }),
    ).toBeEnabled();
  }
  await user.click(within(dialog).getByRole('button', { name: 'Ask the AI to fix it' }));
  await waitFor(() => expect(generate).toHaveBeenCalledTimes(4));
  expect(generate.mock.lastCall?.[1]).toContain('A command is incomplete.');
  expect(generate.mock.lastCall?.[1]).not.toContain('limit of your plan');
});

it('asks before a finished draft is thrown away', async () => {
  const { backend, user } = await draftFixture();
  useAppStore.setState({ toolsChecked: true });
  vi.spyOn(backend, 'generateWorkflow').mockResolvedValue(
    emptyPreview(createEmptyWorkflow('New')),
  );
  render(
    <>
      <ConfirmHost />
      <WorkflowsView />
    </>,
  );
  await user.click(screen.getByRole('button', { name: '✦ Build with AI' }));
  const dialog = screen.getByRole('dialog', { name: 'Build with AI' });
  await user.type(
    within(dialog).getByLabelText('Describe your work in your own words'),
    'My new task',
  );
  await user.click(within(dialog).getByRole('button', { name: '✦ Build it' }));
  await screen.findByRole('heading', { name: /^Draft: / });
  for (const leave of [
    () => user.keyboard('{Escape}'),
    () => user.click(screen.getByRole('button', { name: 'Close generator' })),
    () => user.click(dialog),
  ]) {
    await leave();
    expect(await screen.findByText('Throw this draft away?')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(screen.getByRole('heading', { name: /^Draft: / })).toBeVisible();
  }
  await user.keyboard('{Escape}');
  await user.click(await screen.findByRole('button', { name: 'Throw it away' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  // Without a draft the window closes at once, and the text is still there.
  await user.click(screen.getByRole('button', { name: '✦ Build with AI' }));
  expect(screen.getByLabelText('Describe your work in your own words')).toHaveValue(
    'My new task',
  );
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('keeps a typed request while another page is open, until it became a workflow', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const generator = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    role: 'workflowGenerator',
  });
  const saved = await backend.saveWorkflow(createEmptyWorkflow('Mine'));
  const workflow = createEmptyWorkflow('Good draft');
  vi.spyOn(backend, 'generateWorkflow').mockResolvedValue({
    generationId: 'good',
    proposalName: workflow.name,
    explanation: '',
    workflow,
    issues: [],
    unavailable: [],
    riskLabels: [],
    riskyNodes: [],
    blocking: [],
    repairs: [],
    setupNeeded: [],
    unmappedRoles: [],
  });
  useAppStore.setState({
    workflows: [saved],
    activeWorkflowId: saved.id,
    profiles: [generator],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
    toolsChecked: true,
  });
  const user = userEvent.setup();
  const goal = 'Describe your work in your own words';
  const change = 'What should change? (optional)';
  const openNew = (): Promise<void> =>
    user.click(screen.getByRole('button', { name: '✦ Build with AI' }));
  const openChange = (): Promise<void> =>
    user.click(screen.getByRole('button', { name: '✦ Refine' }));
  const first = render(<WorkflowsView />);
  await openNew();
  await user.type(screen.getByLabelText(goal), 'Draft a plan');
  await user.keyboard('{Escape}');
  await openChange();
  expect(screen.getByLabelText(change)).toHaveValue('');
  await user.type(screen.getByLabelText(change), 'Ask me first');
  await user.keyboard('{Escape}');
  // Settings is another page.
  first.unmount();
  render(<WorkflowsView />);
  await openChange();
  expect(screen.getByLabelText(change)).toHaveValue('Ask me first');
  await user.keyboard('{Escape}');
  await openNew();
  expect(screen.getByLabelText(goal)).toHaveValue('Draft a plan');
  const dialog = screen.getByRole('dialog', { name: 'Build with AI' });
  await user.click(within(dialog).getByRole('button', { name: '✦ Build it' }));
  const use = await within(dialog).findByRole('button', { name: 'Use this draft' });
  // How long it took is for the curious: below the steps and everything to check.
  const timing = within(dialog).getByText('How long the AI took');
  expect(
    within(dialog)
      .getByText(/^Steps \(/)
      .compareDocumentPosition(timing),
  ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  await user.click(use);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await openNew();
  expect(screen.getByLabelText(goal)).toHaveValue('');
});

it('has one entry for the examples of a workflow, which also shares them', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  setUiMode('simple');
  const user = userEvent.setup();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Answers'));
  useAppStore.setState({ workflows: [stored], activeWorkflowId: stored.id });
  render(<WorkflowsView />);
  await user.click(screen.getByRole('button', { name: 'More workflow actions' }));
  const names = screen.getAllByRole('menuitem').map((item) => item.textContent);
  expect(names.filter((name) => /example|sample/i.test(name))).toEqual([
    'Examples and tests',
  ]);
  expect(screen.getByRole('menuitem', { name: 'Show all' })).toBeVisible();
  await user.click(screen.getByRole('menuitem', { name: 'Examples and tests' }));
  const panel = await screen.findByRole('complementary', { name: 'Examples and tests' });
  await user.click(
    await within(panel).findByRole('button', { name: 'Share with examples' }),
  );
  expect(
    await screen.findByRole('dialog', { name: 'Share with examples' }),
  ).toBeVisible();
});

it('reviews each workflow inputs and never carries another workflow values into a run', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const firstWorkflow = createEmptyWorkflow('First inputs');
  firstWorkflow.inputs = [
    { name: 'branch', required: true, default: 'first-default' },
    { name: 'firstOnly', required: false },
  ];
  const secondWorkflow = createEmptyWorkflow('Second inputs');
  secondWorkflow.inputs = [{ name: 'branch', required: true, default: 'second-default' }];
  const first = await backend.saveWorkflow(firstWorkflow);
  const second = await backend.saveWorkflow(secondWorkflow);
  useAppStore.setState({
    workflows: [first, second],
    activeWorkflowId: first.id,
    profiles: [],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
  });
  render(<WorkflowsView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '▶ Run' }));
  expect(screen.getByRole('heading', { name: 'Start run · First inputs' })).toBeVisible();
  await user.clear(screen.getByLabelText('branch (required)'));
  await user.type(screen.getByLabelText('branch (required)'), 'first-user-value');
  await user.type(screen.getByLabelText('firstOnly'), 'first-secret');
  // Switching workflows remounts the floating form: no leaked values.
  await user.click(screen.getByRole('button', { name: /Second inputs/ }));
  expect(await backend.listRuns()).toEqual([]);
  expect(
    screen.getByRole('heading', { name: 'Start run · Second inputs' }),
  ).toBeVisible();
  expect(screen.getByLabelText('branch (required)')).toHaveValue('second-default');
  await user.click(screen.getByRole('button', { name: 'Start run' }));
  await waitFor(async () =>
    expect((await backend.listRuns())[0]?.workflowId).toBe(second.id),
  );
  expect((await backend.listRuns())[0]?.inputs).toEqual({ branch: 'second-default' });
});

it('keeps malformed JSON in the editor without saving a crashing shape', async () => {
  const backend = __setMockBackendForTests();
  const wf = createEmptyWorkflow('Invalid shape');
  const stored = await backend.saveWorkflow(wf);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: wf.id,
    profiles: [],
    validation: [],
    overlayRunId: null,
  });
  const save = vi.spyOn(backend, 'saveWorkflow');
  render(<WorkflowsView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'More workflow actions' }));
  await user.click(screen.getByRole('menuitem', { name: 'Edit as JSON' }));
  const editor = screen.getByLabelText<HTMLTextAreaElement>('Workflow JSON');
  await waitFor(() => expect(editor.value).toContain('"version": 1'));
  await user.clear(editor);
  await user.paste(
    JSON.stringify({
      version: 1,
      name: 'Bad',
      nodes: [{ key: 'a', type: 'command', config: { executable: 'echo', args: 42 } }],
      edges: [],
    }),
  );
  await user.click(screen.getByRole('button', { name: 'Save JSON' }));
  expect(await screen.findByText(/Invalid args/)).toBeInTheDocument();
  expect(screen.getByLabelText('Workflow JSON')).toBeInTheDocument();
  expect(save).not.toHaveBeenCalled();
  // It stands in the window, where the text is that it is about.
  expect(within(screen.getByRole('dialog')).getByRole('alert')).toHaveTextContent(
    'Invalid args',
  );
  await user.click(screen.getByRole('button', { name: 'Save JSON' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Invalid args');
  expect(save).not.toHaveBeenCalled();
});

it('takes no typing in the JSON editor while it waits for the text', async () => {
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Slow answer'));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    profiles: [],
    validation: [],
    overlayRunId: null,
  });
  const encode = backend.encodeWorkflowDocument.bind(backend);
  let answer = (): void => undefined;
  vi.spyOn(backend, 'encodeWorkflowDocument').mockImplementation(async (wf) => {
    await new Promise<void>((resolve) => {
      answer = resolve;
    });
    return encode(wf);
  });
  render(<WorkflowsView />);
  const user = userEvent.setup();
  const open = async (): Promise<HTMLTextAreaElement> => {
    await user.click(screen.getByRole('button', { name: 'More workflow actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Edit as JSON' }));
    const editor = screen.getByLabelText<HTMLTextAreaElement>('Workflow JSON');
    expect(editor.value).toBe('');
    expect(editor).toHaveAttribute('readonly');
    expect(editor).toHaveAttribute('aria-invalid', 'false');
    act(() => answer());
    await waitFor(() => expect(editor.value).toContain('Slow answer'));
    expect(editor).not.toHaveAttribute('readonly');
    return editor;
  };
  await open();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  // The text from before is not shown while the next one is on its way.
  await open();
});

it('observes concrete command edits saved through the JSON editor', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const wf = createEmptyWorkflow('JSON memory');
  wf.defaults = { repoDir: '/project' };
  wf.nodes.push({
    id: 'tests',
    type: 'command',
    label: 'Tests',
    position: { x: 0, y: 100 },
    config: { executable: 'sh', args: ['-c', 'make old'] },
  });
  wf.edges = [
    { id: 'e1', source: wf.nodes[0]!.id, target: 'tests' },
    { id: 'e2', source: 'tests', target: wf.nodes[1]!.id },
  ];
  const stored = await backend.saveWorkflow(wf);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: wf.id,
    profiles: [],
    validation: [],
    overlayRunId: null,
  });
  const observe = vi.spyOn(backend, 'observeEdits');
  render(<WorkflowsView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'More workflow actions' }));
  await user.click(screen.getByRole('menuitem', { name: 'Edit as JSON' }));
  const editor = screen.getByLabelText<HTMLTextAreaElement>('Workflow JSON');
  await waitFor(() => expect(editor.value).toContain('make old'));
  const text = editor.value.replace('make old', 'make test');
  await user.clear(editor);
  await user.paste(text);
  await user.click(screen.getByRole('button', { name: 'Save JSON' }));
  await waitFor(() => expect(screen.queryByLabelText('Workflow JSON')).toBeNull());
  expect(observe).toHaveBeenCalledWith([
    { scope: 'repo:/project', field: 'testCommand', from: 'make old', to: 'make test' },
  ]);
});
it('offers to create the AI helper a pasted workflow names, then uses it', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const wf = createEmptyWorkflow('Old workflow');
  const stored = await backend.saveWorkflow(wf);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: wf.id,
    profiles: [],
    validation: [],
    overlayRunId: null,
  });
  render(
    <>
      <WorkflowsView />
      <ConfirmHost />
    </>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'More workflow actions' }));
  await user.click(screen.getByRole('menuitem', { name: 'Edit as JSON' }));
  const editor = screen.getByLabelText<HTMLTextAreaElement>('Workflow JSON');
  await waitFor(() => expect(editor.value).toContain('"version": 1'));
  await user.clear(editor);
  await user.paste(
    JSON.stringify({
      version: 1,
      name: 'Old workflow',
      nodes: [
        { key: 'start', type: 'start', config: {} },
        {
          key: 'analyse',
          type: 'agent',
          profileName: 'Claude Code — Analyst',
          config: { prompt: 'Analyse the numbers' },
        },
        { key: 'end', type: 'end', config: {} },
      ],
      edges: [
        { from: 'start', to: 'analyse' },
        { from: 'analyse', to: 'end' },
      ],
    }),
  );
  await user.click(screen.getByRole('button', { name: 'Save JSON' }));
  const dialog = await screen.findByRole('alertdialog', {
    name: 'Create the AI helper this workflow uses?',
  });
  expect(dialog).toHaveTextContent('“Claude Code — Analyst”');
  await user.click(within(dialog).getByRole('button', { name: 'Create the helper' }));
  await waitFor(() => expect(screen.queryByLabelText('Workflow JSON')).toBeNull());
  const helper = (await backend.listAgentProfiles()).find(
    (p) => p.name === 'Claude Code — Analyst',
  );
  expect(helper?.role).toBe('analyst');
  const saved = await backend.getWorkflow(wf.id);
  expect(
    saved?.definition.nodes.find((n) => n.type === 'agent')?.config.agentProfileId,
  ).toBe(helper?.id);
});

it('opens simple JSON and preserves the definition through advanced conversion', async () => {
  const backend = __setMockBackendForTests();
  const wf = createEmptyWorkflow('Editable');
  const stored = await backend.saveWorkflow(wf);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: wf.id,
    profiles: [],
    validation: [],
    overlayRunId: null,
  });
  render(<WorkflowsView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'More workflow actions' }));
  await user.click(screen.getByRole('menuitem', { name: 'Edit as JSON' }));
  const editor = screen.getByLabelText<HTMLTextAreaElement>('Workflow JSON');
  await waitFor(() => expect(editor.value).toContain('"version": 1'));
  expect(editor.value).not.toContain('position');
  await user.click(screen.getByRole('radio', { name: 'Advanced JSON' }));
  await waitFor(() => expect(editor.value).toContain('"position"'));
  await user.click(screen.getByRole('button', { name: 'Save JSON' }));
  await waitFor(() =>
    expect(screen.queryByLabelText('Workflow JSON')).not.toBeInTheDocument(),
  );
  expect((await backend.getWorkflow(wf.id))?.definition).toEqual(wf);
});

it('shows only applicable accepted project memory before generation', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  await backend.saveProjectPreference(
    '/project',
    'testCommand',
    'make current',
    'User instructions',
  );
  await backend.saveProjectPreference(
    '/other',
    'testCommand',
    'make other',
    'Other repo',
  );
  const wf = createEmptyWorkflow('Context');
  const stored = await backend.saveWorkflow(wf);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: wf.id,
    profiles: [],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
  });
  render(<WorkflowsView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Build with AI/ }));
  await user.type(screen.getByLabelText('Folder of the project'), '/project');
  await waitFor(() => expect(screen.getByText(/make current/)).toBeInTheDocument());
  expect(screen.queryByText(/make other/)).toBeNull();
});

it('reviews the help of an AI before replacing the current workflow and never runs it', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const original = createEmptyWorkflow('Existing workflow');
  original.defaults = { repoDir: '/project', branch: 'feature/current' };
  const stored = await backend.saveWorkflow(original);
  const profile = await backend.saveAgentProfile({
    ...createDefaultProfile('codex'),
    role: 'workflowAssistance',
  });
  await backend.setSetting('workflow.assistanceProfileId', profile.id);
  const initialWorkflowCount = (await backend.listWorkflows()).length;
  const proposed = {
    ...structuredClone(original),
    name: 'Reviewed improvement',
    defaults: { ...original.defaults, aiRules: 'Use short labels.' },
  };
  const generate = vi.spyOn(backend, 'generateWorkflow').mockResolvedValue({
    generationId: 'assistance',
    proposalName: proposed.name,
    explanation: 'Improve labels.',
    workflow: proposed,
    issues: [],
    unavailable: [],
    riskLabels: [],
    riskyNodes: [],
    blocking: [],
    repairs: [],
    setupNeeded: [],
    unmappedRoles: [],
  });
  const run = vi.spyOn(backend, 'runWorkflow');
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    profiles: [profile],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
  });
  render(<WorkflowsView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '✦ Refine' }));
  await user.type(
    screen.getByLabelText('What should change? (optional)'),
    'Keep approvals and simplify labels',
  );
  await user.click(screen.getByRole('button', { name: 'Show the changes' }));
  const heading = await screen.findByRole('heading', {
    name: 'Draft: Reviewed improvement',
  });
  expect(heading).toHaveFocus();
  const request = screen.getByLabelText('What should change? (optional)');
  expect(request).not.toBeVisible();
  const region = screen.getByRole('region', { name: 'About the draft' });
  const apply = screen.getByRole('button', { name: 'Make these changes' });
  expect(region).not.toContainElement(apply);
  expect(
    within(region)
      .getByText(/^Steps \(/)
      .closest('details'),
  ).not.toHaveAttribute('open');
  const changes = screen.getByRole('region', { name: 'Changes to this workflow' });
  expect(
    within(changes).getByText('Rename the workflow to “Reviewed improvement”'),
  ).toBeVisible();
  expect(within(changes).getByText('Change the rules for every AI step')).toBeVisible();
  expect(within(region).getByRole('region', { name: 'For all steps' })).toHaveTextContent(
    'Use short labels.',
  );
  const exactChanges = within(changes).getByText('The exact changes (JSON)');
  expect(exactChanges.closest('details')).not.toHaveAttribute('open');
  await user.click(exactChanges);
  expect(within(changes).getByText(/"before": "Existing workflow"/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Change what you wrote' }));
  expect(request).toBeVisible();
  expect(request).toHaveFocus();
  expect(request).toHaveValue('Keep approvals and simplify labels');
  await user.click(screen.getByRole('button', { name: 'Show the changes' }));
  expect(
    await screen.findByRole('heading', { name: 'Draft: Reviewed improvement' }),
  ).toHaveFocus();
  expect((await backend.getWorkflow(stored.id))?.name).toBe('Existing workflow');
  expect(generate).toHaveBeenCalledWith(
    profile.id,
    'Keep approvals and simplify labels',
    { dir: '/project', branch: 'feature/current' },
    { workflowId: stored.id, mode: 'optimize' },
    expect.any(Object),
    // The ready actions of apps that possibly fit.
    expect.any(Array),
  );
  act(() =>
    useAppStore.setState({
      workflows: [
        {
          ...stored,
          definition: { ...stored.definition, name: 'New edit while drafting' },
        },
      ],
    }),
  );
  await user.click(screen.getByRole('button', { name: 'Make these changes' }));
  expect(await screen.findAllByText(/changed since this proposal/)).not.toHaveLength(0);
  expect((await backend.getWorkflow(stored.id))?.name).toBe('Existing workflow');
  act(() => useAppStore.setState({ workflows: [stored] }));
  await user.click(screen.getByRole('button', { name: 'Make these changes' }));
  await waitFor(async () =>
    expect((await backend.getWorkflow(stored.id))?.name).toBe('Reviewed improvement'),
  );
  expect(await backend.listWorkflows()).toHaveLength(initialWorkflowCount);
  expect(run).not.toHaveBeenCalled();
});

it('repairs a workflow after a failed run and goes on with that run', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const waysOn = vi.spyOn(backend, 'waysOn').mockResolvedValue({
    again: [],
    changed: [{ id: 'tell', name: 'Tell the team' }],
  });
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Morning prices'));
  // Nobody can hold this one to reading, so it is not offered.
  const other = await backend.saveAgentProfile({
    ...createDefaultProfile('gemini'),
    name: 'Gemini',
  });
  const profile = await backend.saveAgentProfile({
    ...createDefaultProfile('codex'),
    role: 'workflowAssistance',
  });
  const proposal = (workflow: Workflow): GenerationPreview => ({
    generationId: 'repair',
    proposalName: workflow.name,
    explanation: 'The page has another address since Monday. I changed it.',
    workflow,
    issues: [],
    unavailable: [],
    riskLabels: [],
    riskyNodes: [],
    blocking: [],
    repairs: [],
    setupNeeded: [],
    unmappedRoles: [],
  });
  const generate = vi
    .spyOn(backend, 'generateWorkflow')
    .mockResolvedValueOnce(proposal(structuredClone(stored.definition)))
    .mockResolvedValueOnce(
      proposal({ ...structuredClone(stored.definition), name: 'Repaired prices' }),
    );
  const goOn = vi.spyOn(backend, 'goOnWithRun').mockResolvedValue({ runId: 'next' });
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    profiles: [other, profile],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
    view: 'workflows',
    pendingIntent: { kind: 'repair', workflowId: stored.id, runId: 'failed-run' },
  });
  render(
    <>
      <WorkflowsView />
      <ConfirmHost />
    </>,
  );
  const user = userEvent.setup();
  const picker = await screen.findByLabelText('Who drafts it');
  const options = within(picker).getAllByRole('option');
  expect(options.map((option) => option.textContent).join()).not.toMatch(/Gemini/);
  await user.type(
    await screen.findByLabelText('What do you know about it? (optional)'),
    'The site moved',
  );
  await user.click(screen.getByRole('button', { name: 'Suggest a repair' }));
  expect(generate).toHaveBeenCalledWith(
    profile.id,
    'Repair this workflow so that the failed run works next time.\n\nWhat the person knows about it: The site moved',
    {},
    { workflowId: stored.id, mode: 'repair', runId: 'failed-run' },
    expect.any(Object),
    // The ready actions of apps that possibly fit.
    expect.any(Array),
  );
  // An AI that finds nothing to change only says what to do.
  expect(await screen.findByText(/a changed workflow would not help/)).toBeVisible();
  expect(screen.queryByRole('button', { name: /Apply/ })).toBeNull();
  // Without a change, too, nothing is done twice without a word.
  waysOn.mockResolvedValueOnce({ again: [{ id: 'pay', name: 'Order it' }] });
  await user.click(screen.getByRole('button', { name: /^Go on/ }));
  const first = await screen.findByRole('alertdialog');
  expect(first).toHaveTextContent('“Order it” is done again');
  await user.click(within(first).getByRole('button', { name: 'Not now' }));
  expect(goOn).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Retry' }));
  await user.click(
    await screen.findByRole('button', { name: 'Apply and go on with the run' }),
  );
  const question = await screen.findByRole('alertdialog', {
    name: 'Do finished steps again?',
  });
  expect(question).toHaveTextContent('“Tell the team” is done again');
  expect(goOn).not.toHaveBeenCalled();
  await user.click(within(question).getByRole('button', { name: 'Go on' }));
  const version = (await backend.getWorkflow(stored.id))?.updatedAt;
  await waitFor(() =>
    expect(goOn).toHaveBeenCalledWith('failed-run', true, expect.any(String), version),
  );
  expect((await backend.getWorkflow(stored.id))?.name).toBe('Repaired prices');
  expect(useAppStore.getState().view).toBe('runs');
});

it('rechecks the assistance base after delayed missing-profile creation', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const original = createEmptyWorkflow('Original for delayed profile');
  const stored = await backend.saveWorkflow(original);
  const assistant = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    role: 'workflowAssistance',
  });
  const proposed = structuredClone(original);
  proposed.nodes.push({
    id: 'plan',
    type: 'agent',
    label: 'Plan',
    position: { x: 0, y: 0 },
    config: { agentRole: 'planning', prompt: 'Plan' },
  });
  vi.spyOn(backend, 'generateWorkflow').mockResolvedValue({
    generationId: 'delayed',
    proposalName: proposed.name,
    explanation: '',
    workflow: proposed,
    issues: [],
    unavailable: [],
    riskLabels: [],
    riskyNodes: [],
    blocking: ["No AI does the work 'planning' yet."],
    repairs: [],
    setupNeeded: [],
    unmappedRoles: ['planning'],
  });
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    profiles: [assistant],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
  });
  render(<WorkflowsView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '✦ Refine' }));
  await user.click(screen.getByRole('button', { name: 'Show the changes' }));
  await screen.findByRole('button', { name: 'Add one AI and use it' });
  const saveProfile = backend.saveAgentProfile.bind(backend);
  let completeProfile: (() => Promise<void>) | undefined;
  const delayed = vi.spyOn(backend, 'saveAgentProfile').mockImplementationOnce(
    (profile) =>
      new Promise((resolve) => {
        completeProfile = async () => resolve(await saveProfile(profile));
      }),
  );
  await user.click(screen.getByRole('button', { name: 'Add one AI and use it' }));
  await waitFor(() => expect(delayed).toHaveBeenCalledOnce());
  const edited = {
    ...stored,
    definition: { ...stored.definition, name: 'Changed during profile setup' },
  };
  act(() => useAppStore.setState({ workflows: [edited] }));
  await act(async () => {
    await completeProfile?.();
  });
  expect(await screen.findAllByText(/changed since this proposal/)).not.toHaveLength(0);
  expect((await backend.getWorkflow(stored.id))?.definition.nodes).toHaveLength(
    original.nodes.length,
  );
  expect(
    useAppStore.getState().workflows.find((w) => w.id === stored.id)?.definition.name,
  ).toBe('Changed during profile setup');
});

it('replaces redundant editor Save with autosave feedback and a working retry', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Autosaved header'));
  const actualSave = backend.saveWorkflow.bind(backend);
  const save = vi
    .spyOn(backend, 'saveWorkflow')
    .mockRejectedValue(new Error('Disk temporarily unavailable'));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    profiles: [],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
    workflowSaveStates: {},
  });
  render(<WorkflowsView />);
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  act(() =>
    useAppStore
      .getState()
      .updateActiveWorkflow({ ...stored.definition, name: 'Retained draft' }),
  );
  expect(document.querySelector('.workflow-topbar')?.textContent).not.toContain('Saved');
  await waitFor(() =>
    expect(screen.getByRole('alert')).toHaveTextContent('Disk temporarily unavailable'),
  );
  save.mockImplementation(actualSave);
  await userEvent.setup().click(screen.getByRole('button', { name: 'Retry save' }));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saved'));
  expect((await backend.getWorkflow(stored.id))?.name).toBe('Retained draft');
});

it('offers both versions when a workflow was also saved somewhere else', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Shared'));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    profiles: [],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
    workflowSaveStates: {},
    uiNotices: [],
  });
  render(<WorkflowsView />);
  await backend.saveWorkflow({ ...stored.definition, name: 'Saved elsewhere' });
  act(() =>
    useAppStore
      .getState()
      .updateActiveWorkflow({ ...stored.definition, name: 'Edited here' }),
  );
  const copy = await screen.findByRole('button', { name: 'Keep mine as a copy' });
  expect(screen.getByRole('button', { name: 'Use newer version' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Retry save' })).toBeNull();
  await userEvent.setup().click(copy);
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Keep mine as a copy' })).toBeNull(),
  );
  const names = (await backend.listWorkflows()).map((w) => w.name);
  expect(names).toContain('Edited here (copy)');
  expect(names).toContain('Saved elsewhere');
});

it('asks what to do when the workflow changed while its JSON was open', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Opened'));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    profiles: [],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
    workflowSaveStates: {},
    uiNotices: [],
  });
  render(<WorkflowsView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'More workflow actions' }));
  await user.click(screen.getByRole('menuitem', { name: 'Edit as JSON' }));
  const editor = screen.getByLabelText<HTMLTextAreaElement>('Workflow JSON');
  await waitFor(() => expect(editor.value).toContain('Opened'));
  const newer = await backend.saveWorkflow({
    ...stored.definition,
    name: 'Saved elsewhere',
  });
  act(() => useAppStore.setState({ workflows: [newer] }));
  const text = editor.value.replace('Opened', 'Edited as JSON');
  await user.clear(editor);
  await user.paste(text);
  await user.click(screen.getByRole('button', { name: 'Save JSON' }));
  const copy = await screen.findByRole('button', { name: 'Keep mine as a copy' });
  expect(screen.queryByLabelText('Workflow JSON')).toBeNull();
  expect((await backend.getWorkflow(stored.id))?.name).toBe('Saved elsewhere');
  await user.click(copy);
  await waitFor(async () =>
    expect((await backend.listWorkflows()).map((w) => w.name)).toContain(
      'Edited as JSON (copy)',
    ),
  );
});

it('keeps the JSON editor open while only it has the edits', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Opened'));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    profiles: [],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
    workflowSaveStates: {
      [stored.id]: { status: 'error', error: 'A newer workflow.', conflict: true },
    },
    uiNotices: [],
  });
  render(<WorkflowsView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'More workflow actions' }));
  await user.click(screen.getByRole('menuitem', { name: 'Edit as JSON' }));
  const editor = screen.getByLabelText<HTMLTextAreaElement>('Workflow JSON');
  await waitFor(() => expect(editor.value).toContain('Opened'));
  await user.clear(editor);
  await user.paste('{"name": "Long work", ');
  await user.click(screen.getByRole('button', { name: 'Save JSON' }));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Save JSON' })).toBeEnabled(),
  );
  expect(screen.getByLabelText('Workflow JSON')).toHaveValue('{"name": "Long work", ');
});

it('ignores the answer for a JSON editor that was closed again', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Opened'));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    profiles: [],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
    workflowSaveStates: {},
    uiNotices: [],
  });
  const encode = backend.encodeWorkflowDocument.bind(backend);
  let answer = (): void => {};
  vi.spyOn(backend, 'encodeWorkflowDocument').mockImplementationOnce(async (workflow) => {
    await new Promise<void>((resolve) => {
      answer = resolve;
    });
    return encode(workflow);
  });
  render(<WorkflowsView />);
  const user = userEvent.setup();
  const open = async (): Promise<void> => {
    await user.click(screen.getByRole('button', { name: 'More workflow actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Edit as JSON' }));
  };
  await open();
  await user.click(screen.getByRole('button', { name: 'Close the text' }));
  const newer = await backend.saveWorkflow({
    ...stored.definition,
    name: 'Saved elsewhere',
  });
  act(() => useAppStore.setState({ workflows: [newer] }));
  await open();
  const editor = screen.getByLabelText<HTMLTextAreaElement>('Workflow JSON');
  await waitFor(() => expect(editor.value).toContain('Saved elsewhere'));
  await act(async () => {
    answer();
    await Promise.resolve();
  });
  expect(editor.value).toContain('Saved elsewhere');
});

it('flushes an editor draft before saving it as a template', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Old saved name'));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    profiles: [],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
    workflowSaveStates: {},
  });
  render(<WorkflowsView />);
  act(() =>
    useAppStore
      .getState()
      .updateActiveWorkflow({ ...stored.definition, name: 'Current edited name' }),
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'More workflow actions' }));
  await user.click(screen.getByRole('menuitem', { name: 'Save as template' }));
  // Pressed twice while the answer takes its time, it is still one template.
  const once = backend.saveWorkflowAsTemplate.bind(backend);
  let go = (): void => undefined;
  const wait = new Promise<void>((resolve) => {
    go = resolve;
  });
  const saves = vi
    .spyOn(backend, 'saveWorkflowAsTemplate')
    .mockImplementation(async (...args) => {
      await wait;
      return once(...args);
    });
  await user.dblClick(screen.getByRole('button', { name: 'Save template' }));
  await waitFor(() => expect(saves).toHaveBeenCalled());
  await user.click(screen.getByRole('button', { name: 'Save template' }));
  go();
  await waitFor(async () => expect((await backend.listTemplates()).user).toHaveLength(1));
  expect(saves).toHaveBeenCalledOnce();
  expect((await backend.listTemplates()).user[0]?.workflow.name).toBe(
    'Current edited name',
  );
});

async function saveAsTemplateWith(node: WorkflowNode): Promise<{
  backend: ReturnType<typeof __setMockBackendForTests>;
  user: ReturnType<typeof userEvent.setup>;
  issues: ValidationIssue[];
}> {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const workflow = createEmptyWorkflow('Template source');
  // Put the step between Start and End so it is the only thing unfinished.
  const [start, end] = [
    workflow.nodes.find((n) => n.type === 'start'),
    workflow.nodes.find((n) => n.type === 'end'),
  ];
  if (start === undefined || end === undefined) throw new Error('fixture');
  workflow.nodes.push(node);
  workflow.edges = [
    { id: 'in', source: start.id, target: node.id },
    { id: 'out', source: node.id, target: end.id },
  ];
  const stored = await backend.saveWorkflow(workflow);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    profiles: [],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
    workflowSaveStates: {},
  });
  render(<WorkflowsView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'More workflow actions' }));
  await user.click(screen.getByRole('menuitem', { name: 'Save as template' }));
  const issues = (await backend.validateWorkflow(workflow)).filter(
    (i) => i.severity === 'error',
  );
  return { backend, user, issues };
}

it('lists the setup a saved template will ask for, without blocking the save', async () => {
  const { backend, user, issues } = await saveAsTemplateWith({
    id: 'commit',
    type: 'git',
    label: 'Commit',
    position: { x: 0, y: 0 },
    config: { gitOp: { op: 'commit', message: 'x' } },
  });
  expect(issues.map((i) => i.code)).toEqual(['git-dir-required']);
  const list = await screen.findByRole('list', { name: 'What the template needs' });
  expect(list).toHaveTextContent(issues[0]?.message ?? 'missing');
  expect(
    screen.queryByRole('list', {
      name: 'What to fix before the template can be used',
    }),
  ).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Save template' }));
  await waitFor(async () => expect((await backend.listTemplates()).user).toHaveLength(1));
  expect(
    await screen.findByText(/Who uses it is first asked for 1 thing to set up\./),
  ).toBeInTheDocument();
});

it('says which problems Use template will refuse, apart from setup', async () => {
  const { backend, user, issues } = await saveAsTemplateWith({
    id: 'blank',
    type: 'command',
    label: 'Blank',
    position: { x: 0, y: 0 },
    config: {},
  });
  expect(issues.every((i) => !SETUP_ISSUE_CODES.includes(i.code))).toBe(true);
  const list = await screen.findByRole('list', {
    name: 'What to fix before the template can be used',
  });
  for (const issue of issues) expect(list).toHaveTextContent(issue.message);
  expect(screen.queryByRole('list', { name: 'What the template needs' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Save template' }));
  await waitFor(async () => expect((await backend.listTemplates()).user).toHaveLength(1));
  expect(
    await screen.findByText(/It can be used once 1 problem is fixed/),
  ).toBeInTheDocument();
});

it('opens the generator with a goal from Home, without the last repository', async () => {
  localStorage.clear();
  localStorage.setItem('orchevia.genRepo.v1', '/home/me/code/app');
  localStorage.setItem('orchevia.genInputs.v1', 'private=old value');
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Any'));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    profiles: [],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
    pendingIntent: { kind: 'generate', goal: 'Write a launch email for our new plan' },
  });
  render(<WorkflowsView />);
  expect(screen.getByLabelText('Describe your work in your own words')).toHaveValue(
    'Write a launch email for our new plan',
  );
  expect(screen.getByLabelText('Folder of the project')).toHaveValue('');
  expect(screen.queryByText(/1 declared/)).toBeNull();
  // The request is done once.
  expect(useAppStore.getState().pendingIntent).toBeNull();
});

it('goes back to Home with the text and the files when nothing was built', async () => {
  const { backend, user } = await draftFixture();
  useAppStore.setState({
    toolsChecked: true,
    typedRequests: {},
    view: 'home',
    homeTask: 'Sort my invoices',
    homeFiles: ['/home/me/may.pdf'],
  });
  const Page = (): React.JSX.Element =>
    useAppStore((s) => s.view) === 'home' ? <HomeView /> : <WorkflowsView />;
  render(
    <>
      <ConfirmHost />
      <Page />
    </>,
  );
  const box = (): HTMLElement => screen.getByLabelText('Describe what you want done');
  const build = (): Promise<void> =>
    user.click(screen.getAllByRole('button', { name: 'Build with AI' })[0]!);
  const goal = (): HTMLElement =>
    screen.getByLabelText('Describe your work in your own words');
  await build();
  expect((goal() as HTMLTextAreaElement).value).toMatch(
    /^Sort my invoices\n\n.*may\.pdf/,
  );
  // The change goes along, and the sentence about the files is not for the box.
  await user.type(goal(), ' by date', { initialSelectionStart: 16 });
  await user.selectOptions(screen.getByLabelText('When does it start?'), 'hand');
  await user.keyboard('{Escape}');
  expect(useAppStore.getState().view).toBe('home');
  expect(box()).toHaveValue('Sort my invoices by date');
  await waitFor(() => expect(box()).toHaveFocus());
  expect(useAppStore.getState().homeFiles).toEqual(['/home/me/may.pdf']);

  // The same text again still has what was chosen in the window.
  await build();
  expect(screen.getByLabelText('When does it start?')).toHaveValue('hand');
  vi.spyOn(backend, 'generateWorkflow').mockResolvedValue(
    emptyPreview(createEmptyWorkflow('Invoices by date')),
  );
  await user.click(screen.getByRole('button', { name: '✦ Build it' }));
  await user.click(await screen.findByRole('button', { name: 'Use this draft' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(useAppStore.getState()).toMatchObject({
    view: 'workflows',
    homeTask: '',
    homeFiles: [],
  });
});

it('goes back to the search in Templates that led to the builder', async () => {
  const { user } = await draftFixture();
  useAppStore.setState({ typedRequests: {}, templateQuery: 'aquarium' });
  useAppStore.getState().setView('templates');
  openBuilder('aquarium');
  const { unmount } = render(<WorkflowsView />);
  await user.click(screen.getByRole('button', { name: 'Close generator' }));
  expect(useAppStore.getState()).toMatchObject({
    view: 'templates',
    templateQuery: 'aquarium',
  });
  unmount();
  // Asked for on the page itself, the window leaves it alone.
  useAppStore.setState({ view: 'workflows' });
  render(<WorkflowsView />);
  await user.click(screen.getByRole('button', { name: '✦ Build with AI' }));
  await user.keyboard('{Escape}');
  expect(useAppStore.getState().view).toBe('workflows');
});

it('starts the selected workflow when Home asks to run it', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Weekly'));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    profiles: [],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
    pendingIntent: { kind: 'run' },
  });
  render(<WorkflowsView />);
  expect(
    await screen.findByRole('dialog', { name: 'Start run · Weekly' }),
  ).toBeInTheDocument();
  expect(useAppStore.getState().pendingIntent).toBeNull();
});

it('opens a rehearsal for a step that is not tried by itself', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Weekly'));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    profiles: [],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
    pendingIntent: { kind: 'rehearse' },
  });
  render(<WorkflowsView />);
  expect(
    await screen.findByRole('dialog', { name: 'Rehearse · Weekly' }),
  ).toBeInTheDocument();
  expect(useAppStore.getState().pendingIntent).toBeNull();
});

it('names one thing to finish and opens its step when a run cannot start', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const empty = createEmptyWorkflow('Not ready');
  const [start, end] = empty.nodes;
  if (!start || !end) throw new Error('fixture');
  const stored = await backend.saveWorkflow({
    ...empty,
    nodes: [
      start,
      {
        id: 'ask',
        type: 'workflow',
        position: { x: 0, y: 0 },
        label: 'Others',
        config: {},
      },
      { id: 'app', type: 'mcp', position: { x: 0, y: 0 }, label: 'My app', config: {} },
      end,
    ],
    edges: [
      { id: 'e1', source: start.id, target: 'ask' },
      { id: 'e2', source: 'ask', target: 'app' },
      { id: 'e3', source: 'app', target: end.id },
    ],
  });
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    selectedNodeId: null,
    profiles: [],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
    pendingIntent: null,
  });
  const run = vi.spyOn(backend, 'runWorkflow');
  render(<WorkflowsView />);
  await userEvent.setup().click(screen.getByRole('button', { name: '▶ Run' }));
  await waitFor(() => expect(useAppStore.getState().selectedNodeId).toBe('ask'));
  const said = await screen.findByText(/^Others: Choose the workflow this step runs\./);
  expect(said).toHaveTextContent('After that, 2 more things to finish.');
  expect(said).not.toHaveTextContent('My app');
  expect(run).not.toHaveBeenCalled();
});

it('handles a palette request while Workflows is already open', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Open'));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    profiles: [],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
    pendingIntent: null,
  });
  render(<WorkflowsView />);
  act(() => {
    useAppStore
      .getState()
      .setPendingIntent({ kind: 'generate', goal: 'Summarize notes' });
  });
  expect(
    await screen.findByLabelText('Describe your work in your own words'),
  ).toHaveValue('Summarize notes');
  expect(useAppStore.getState().pendingIntent).toBeNull();
  act(() => {
    useAppStore.getState().setPendingIntent({ kind: 'new' });
  });
  // Exactly one new workflow, however often the store notifies.
  await waitFor(() =>
    expect(
      useAppStore.getState().workflows.filter((w) => w.name.startsWith('Untitled')),
    ).toHaveLength(1),
  );
  expect(useAppStore.getState().pendingIntent).toBeNull();
});

function emptyPreview(
  workflow: ReturnType<typeof createEmptyWorkflow>,
): GenerationPreview {
  return {
    generationId: 'drafter',
    proposalName: workflow.name,
    explanation: '',
    workflow,
    issues: [],
    unavailable: [],
    riskLabels: [],
    riskyNodes: [],
    blocking: [],
    repairs: [],
    setupNeeded: [],
    unmappedRoles: [],
  };
}

it('uses the selected AI to draft and refine workflows', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const codex = await backend.saveAgentProfile({
    ...createDefaultProfile('codex'),
    name: 'Codex assistant',
    role: 'workflowAssistance',
  });
  const claude = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    name: 'Claude writer',
    role: 'writer',
  });
  await backend.setSetting('workflow.assistanceProfileId', codex.id);
  const original = createEmptyWorkflow('Assist me');
  const stored = await backend.saveWorkflow(original);
  const generate = vi
    .spyOn(backend, 'generateWorkflow')
    .mockResolvedValue(emptyPreview(structuredClone(original)));
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    profiles: [codex, claude],
    tools: [],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
  });
  render(<WorkflowsView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '✦ Refine' }));
  const picker = screen.getByLabelText('Who drafts it');
  // The saved assistance profile is shown first…
  await waitFor(() => expect(picker).toHaveValue(`profile:${codex.id}`));
  // …and the one picked is the one that drafts.
  await user.selectOptions(picker, `profile:${claude.id}`);
  await user.click(screen.getByRole('button', { name: 'Show the changes' }));
  await waitFor(() => expect(generate).toHaveBeenCalled());
  expect((generate.mock.calls[0] as unknown[] | undefined)?.[0]).toBe(claude.id);
});

it('sets up a profile on a CLI picked without one, and remembers the pick', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const claude = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    name: 'Claude generator',
    role: 'workflowGenerator',
  });
  const generate = vi
    .spyOn(backend, 'generateWorkflow')
    .mockResolvedValue(emptyPreview(createEmptyWorkflow('Drafted')));
  useAppStore.setState({
    workflows: [],
    activeWorkflowId: null,
    profiles: [claude],
    tools: [codexTool, { id: 'claude', displayName: 'Claude Code', installed: true }],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
  });
  const view = render(<WorkflowsView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Build with AI/ }));
  const picker = screen.getByLabelText('Who drafts it');
  expect(picker).toHaveValue(`profile:${claude.id}`);
  expect(within(picker).getByRole('option', { name: 'Codex' })).toBeInTheDocument();
  expect(
    within(picker).getByRole('option', { name: 'Gemini CLI (not on this computer)' }),
  ).toBeInTheDocument();
  await user.selectOptions(picker, 'new:codex');
  await user.type(
    screen.getByLabelText('Describe your work in your own words'),
    'Plan my week',
  );
  await user.click(
    within(screen.getByRole('dialog', { name: 'Build with AI' })).getByRole('button', {
      name: '✦ Build it',
    }),
  );
  await waitFor(() => expect(generate).toHaveBeenCalled());
  const made = (await backend.listAgentProfiles()).find((p) => p.adapter === 'codex');
  expect(made).toMatchObject({
    name: 'Codex — Workflow generator',
    role: 'workflowGenerator',
    model: 'gpt-6.3-astra',
  });
  expect((generate.mock.calls[0] as unknown[] | undefined)?.[0]).toBe(made?.id);
  view.unmount();
  // The next draft starts on the same AI.
  useAppStore.setState({ profiles: await backend.listAgentProfiles() });
  render(<WorkflowsView />);
  await user.click(screen.getByRole('button', { name: /Build with AI/ }));
  expect(screen.getByLabelText('Who drafts it')).toHaveValue(`profile:${made?.id ?? ''}`);
});

it('tells the AI how the work starts, and offers that start once the draft is a workflow', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const drafter = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    role: 'workflowGenerator',
  });
  const wf = createEmptyWorkflow('Mail plan');
  wf.nodes.push({
    id: 'tell',
    type: 'message',
    label: 'Tell me',
    position: { x: 0, y: 0 },
    config: { subject: 'Done', message: 'Sorted', sendTo: 'inbox' },
  });
  const generate = vi.spyOn(backend, 'generateWorkflow').mockResolvedValue({
    generationId: 'start',
    workflow: wf,
    proposalName: 'Mail plan',
    explanation: '',
    issues: [],
    unavailable: [],
    riskLabels: [],
    riskyNodes: [],
    blocking: [],
    repairs: [],
    setupNeeded: [],
    unmappedRoles: [],
  });
  useAppStore.setState({
    workflows: [],
    activeWorkflowId: null,
    profiles: [drafter],
    tools: [{ id: 'claude', displayName: 'Claude', installed: true }],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
    startWishes: {},
    schedules: [],
    watchers: [],
  });
  render(<WorkflowsView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Build with AI/ }));
  const dialog = screen.getByRole('dialog', { name: 'Build with AI' });
  await user.type(
    within(dialog).getByLabelText('Describe your work in your own words'),
    'Every Monday at 9, sort my mails',
  );
  expect(within(dialog).getByLabelText('When does it start?')).toHaveDisplayValue(
    /Every Monday at 9:00/,
  );
  await user.click(within(dialog).getByRole('button', { name: '✦ Build it' }));
  await user.click(await within(dialog).findByRole('button', { name: 'Use this draft' }));
  const request = String((generate.mock.calls[0] as unknown[] | undefined)?.[1]);
  expect(request).toMatch(/^Every Monday at 9, sort my mails\n/);
  expect(request).toContain('by itself, every Monday at 09:00');
  await user.click(await screen.findByRole('button', { name: 'Set up the start' }));
  expect(useAppStore.getState().pendingAutomation).toMatchObject({
    kind: 'schedule',
    schedule: { kind: { kind: 'weekly', weekday: 'mon', hour: 9, minute: 0 } },
  });
});

it('keeps the chosen start with the request, and not for another one', async () => {
  localStorage.clear();
  __setMockBackendForTests();
  useAppStore.setState({
    workflows: [],
    activeWorkflowId: null,
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
    typedRequests: {},
  });
  const user = userEvent.setup();
  const start = (): HTMLElement => screen.getByLabelText('When does it start?');
  const { unmount } = render(<WorkflowsView />);
  await user.click(screen.getByRole('button', { name: /Build with AI/ }));
  await user.type(
    screen.getByLabelText('Describe your work in your own words'),
    'Every Monday, sort my mails',
  );
  await user.selectOptions(start(), 'hand');
  unmount();
  render(<WorkflowsView />);
  await user.click(screen.getByRole('button', { name: /Build with AI/ }));
  expect(screen.getByLabelText('Describe your work in your own words')).toHaveValue(
    'Every Monday, sort my mails',
  );
  expect(start()).toHaveValue('hand');
  act(() =>
    useAppStore
      .getState()
      .setPendingIntent({ kind: 'generate', goal: 'Every day, water the plants' }),
  );
  expect(start()).toHaveDisplayValue(/Every day/);
});

async function reviewPersonalDraft(): Promise<{
  backend: ReturnType<typeof __setMockBackendForTests>;
  user: ReturnType<typeof userEvent.setup>;
  writer: ReturnType<typeof createDefaultProfile>;
  drafter: ReturnType<typeof createDefaultProfile>;
  tracker: Awaited<
    ReturnType<ReturnType<typeof __setMockBackendForTests>['saveMcpServer']>
  >;
  wf: ReturnType<typeof createEmptyWorkflow>;
}> {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const drafter = await backend.saveAgentProfile({
    ...createDefaultProfile('custom'),
    name: 'My local helper',
    executable: 'ollama',
    role: 'workflowGenerator',
    extraArgs: ['run', 'example'],
  });
  const writer = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    name: 'French writer',
    bestFor: 'Customer emails in French',
    role: 'writer',
    permissionLevel: 'fullAccess',
  });
  const tracker = await backend.saveMcpServer({
    id: 'tickets',
    name: 'Work Jira',
    enabled: true,
    command: 'jira',
    args: [],
  });
  const other = await backend.saveMcpServer({ ...tracker, id: 'search', name: 'Search' });
  const wf = createEmptyWorkflow('Weekly notes');
  const position = { x: 0, y: 100 };
  wf.nodes.push(
    {
      id: 'notes',
      type: 'agent',
      label: 'Summarize',
      position,
      config: { prompt: 'Summarize', agentRole: 'researcher', sessionGroup: 'notes' },
    },
    {
      id: 'reply',
      type: 'agent',
      label: 'Write',
      position,
      config: { prompt: 'Write', agentRole: 'writer' },
    },
    {
      id: 'ticket',
      type: 'ticket',
      label: 'Read',
      position,
      config: { ticketKey: 'ENG-1' },
    },
    {
      id: 'files',
      type: 'mcp',
      label: 'Browse',
      position,
      config: { mcpTool: 'list_files' },
    },
  );
  const proposal = {
    ...emptyPreview(wf),
    unmappedRoles: ['researcher', 'writer'],
    blocking: [
      "No AI does the work 'researcher' yet.",
      "No AI does the work 'writer' yet.",
    ],
    mcpTools: { tickets: ['jira_get_issue'], search: ['search_pages'] },
    setupNeeded: ['Read: Connect ticket', 'Browse: Connect files'],
    issues: [
      {
        code: 'ticket-server-required',
        nodeId: 'ticket',
        message: 'Connect ticket',
        severity: 'error' as const,
      },
      {
        code: 'mcp-server-required',
        nodeId: 'files',
        message: 'Connect files',
        severity: 'error' as const,
      },
    ],
  };
  vi.spyOn(backend, 'generateWorkflow').mockResolvedValue(proposal);
  useAppStore.setState({
    workflows: [],
    activeWorkflowId: null,
    profiles: [writer, drafter],
    tools: [{ id: 'cli-ollama', displayName: 'Ollama', installed: true }],
    preferences: [],
    mcpServers: [tracker, other],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
  });
  render(<WorkflowsView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Build with AI/ }));
  expect(screen.getByLabelText('Who drafts it')).toHaveValue(`profile:${drafter.id}`);
  await user.type(
    screen.getByLabelText('Describe your work in your own words'),
    'Write an email',
  );
  await user.click(
    within(screen.getByRole('dialog', { name: 'Build with AI' })).getByRole('button', {
      name: '✦ Build it',
    }),
  );
  await screen.findByLabelText('AI helper for Write');
  return { backend, user, writer, drafter, tracker, wf };
}
it('reviews the actual custom helper and the only app with a tool before saving', async () => {
  const { backend, user, writer, drafter, tracker, wf } = await reviewPersonalDraft();
  const helper = screen.getByLabelText('AI helper for Write');
  expect(helper).toHaveValue(drafter.id);
  await user.selectOptions(helper, writer.id);
  expect(screen.getByText('Customer emails in French')).toBeVisible();
  expect(screen.getByText(/It may do everything on this computer/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Undo the choice for Write' }));
  expect(helper).toHaveValue(drafter.id);
  await user.selectOptions(helper, writer.id);
  const app = screen.getByLabelText('App for Read');
  expect(app).toHaveValue(tracker.id);
  expect(screen.getByText('The only checked app that offers this.')).toBeVisible();
  expect(within(app).queryByRole('option', { name: /Search/ })).toBeNull();
  expect(screen.getByLabelText('App for Browse')).toBeDisabled();
  // The person can still leave it for later.
  await user.selectOptions(app, '');
  expect(screen.getByText('Read: Connect ticket')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Undo the choice for Read' }));
  expect(app).toHaveValue(tracker.id);
  expect(screen.queryByText('Read: Connect ticket')).toBeNull();
  expect(screen.getByText('Browse: Connect files')).toBeVisible();
  await user.click(screen.getByText('The exact draft (JSON)'));
  expect(screen.getByText(/"mcpServerId": "tickets"/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Use this draft' }));
  await waitFor(() =>
    expect(screen.queryByRole('dialog', { name: 'Build with AI' })).toBeNull(),
  );
  const saved = (await backend.getWorkflow(wf.id))?.definition.nodes;
  expect(saved?.find((n) => n.id === 'notes')?.config).toEqual({
    agentProfileId: drafter.id,
    prompt: 'Summarize',
  });
  expect(saved?.find((n) => n.id === 'reply')?.config.agentProfileId).toBe(writer.id);
  expect(saved?.find((n) => n.id === 'ticket')?.config.mcpServerId).toBe(tracker.id);
  expect(saved?.find((n) => n.id === 'files')?.config.mcpServerId).toBeUndefined();
  expect(wf.nodes.find((n) => n.id === 'notes')?.config.sessionGroup).toBe('notes');
  expect(await backend.listAgentProfiles()).toHaveLength(2);
});
it('rejects an app changed since discovery and allows deferring setup without rebinding it', async () => {
  const { backend, user, tracker, wf } = await reviewPersonalDraft();
  await user.selectOptions(screen.getByLabelText('App for Read'), tracker.id);
  await backend.saveMcpServer({ ...tracker, enabled: false });
  const accept = screen.getByRole('button', { name: 'Use this draft' });
  await user.click(accept);
  expect((await screen.findAllByText(/A selected app changed/)).length).toBeGreaterThan(
    0,
  );
  expect(await backend.getWorkflow(wf.id)).toBeNull();
  expect(screen.getByLabelText('App for Read')).toHaveValue('');
  expect(screen.getByLabelText('App for Read')).toBeDisabled();
  await user.click(accept);
  await waitFor(async () =>
    expect(
      (await backend.getWorkflow(wf.id))?.definition.nodes.every(
        (n) => n.config.mcpServerId === undefined,
      ),
    ).toBe(true),
  );
});
it('shows installation help for a missing saved drafter and rechecks before creating any profile', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const tool = { id: 'codex', displayName: 'Codex', installed: false };
  const profile = await backend.saveAgentProfile({
    ...createDefaultProfile('codex'),
    name: 'Drafts',
  });
  useAppStore.setState({
    workflows: [],
    activeWorkflowId: null,
    profiles: [profile],
    tools: [tool],
    preferences: [],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
  });
  const detect = vi
    .spyOn(backend, 'detectTools')
    .mockResolvedValue([{ ...tool, installed: true }]);
  render(<WorkflowsView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Build with AI/ }));
  const dialog = within(screen.getByRole('dialog', { name: 'Build with AI' }));
  // One button goes on, and the command is there for who wants it.
  expect(dialog.queryByRole('button', { name: '✦ Build it' })).toBeNull();
  expect(dialog.getByText('npm install -g @openai/codex')).not.toBeVisible();
  await user.click(dialog.getByRole('button', { name: 'Connect an AI' }));
  expect(useAppStore.getState().connectAiOpen).toBe(true);
  await user.click(dialog.getByText('Install Codex yourself'));
  expect(dialog.getByText('npm install -g @openai/codex')).toBeVisible();
  await user.click(dialog.getByRole('button', { name: 'Check again' }));
  expect(await dialog.findByRole('button', { name: '✦ Build it' })).toBeEnabled();
  expect(detect).toHaveBeenCalledTimes(1);
  expect(await backend.listAgentProfiles()).toEqual([profile]);
});
it('cleans up temporary role profiles after a failed save and retries without duplicates', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const writer = await backend.saveAgentProfile({
    ...createDefaultProfile('codex'),
    role: 'workflowGenerator',
  });
  const wf = createEmptyWorkflow('Draft');
  wf.nodes.push({
    id: 'notes',
    type: 'agent',
    label: 'Write',
    position: { x: 0, y: 0 },
    config: { prompt: 'Explain', agentRole: 'writer' },
  });
  wf.nodes.push({
    id: 'verify',
    type: 'agent',
    label: 'Verify',
    position: { x: 0, y: 50 },
    config: { prompt: 'Check', agentProfileId: writer.id },
  });
  vi.spyOn(backend, 'generateWorkflow').mockResolvedValue({
    ...emptyPreview(wf),
    unmappedRoles: ['writer'],
  });
  vi.spyOn(backend, 'saveWorkflow').mockRejectedValueOnce(new Error('Save failed'));
  useAppStore.setState({
    workflows: [],
    activeWorkflowId: null,
    profiles: [writer],
    tools: [],
    preferences: [],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
  });
  render(<WorkflowsView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Build with AI/ }));
  await user.type(
    screen.getByLabelText('Describe your work in your own words'),
    'Explain',
  );
  await user.click(
    within(screen.getByRole('dialog', { name: 'Build with AI' })).getByRole('button', {
      name: '✦ Build it',
    }),
  );
  const accept = await screen.findByRole('button', { name: 'Add one AI and use it' });
  const updated = await backend.saveAgentProfile({
    ...writer,
    name: 'Changed while reviewing',
  });
  await user.click(accept);
  await screen.findByText(/AI changed for “Verify”/);
  expect(await backend.listAgentProfiles()).toEqual([updated]);
  expect(useAppStore.getState().profiles).toEqual([updated]);
  await user.click(accept);
  await screen.findAllByText('Save failed');
  expect(await backend.listAgentProfiles()).toEqual([updated]);
  await user.click(accept);
  await waitFor(async () => expect(await backend.getWorkflow(wf.id)).not.toBeNull());
  expect(await backend.listAgentProfiles()).toHaveLength(2);
});

it('compares apps to discovery even after a store refresh and can check a skipped app on request', async () => {
  const { backend, user, tracker } = await reviewPersonalDraft();
  const pick = screen.getByLabelText('App for Read');
  await user.selectOptions(pick, tracker.id);
  const changed = await backend.saveMcpServer({
    ...tracker,
    args: ['different-workspace'],
  });
  const list = vi
    .spyOn(backend, 'mcpListTools')
    .mockRejectedValueOnce(new Error('Could not reach app'))
    .mockResolvedValue([{ name: 'jira_get_issue', description: 'Read an issue' }]);
  act(() => {
    useAppStore.setState({ mcpServers: [changed] });
  });
  expect(screen.getByRole('button', { name: 'Use this draft' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Undo the choice for Read' }));
  await user.click(screen.getByText(/Apps still to check/));
  expect(list).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Check Work Jira' }));
  expect(await screen.findByText(/Could not check Work Jira/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Check Work Jira' }));
  await waitFor(() => expect(pick).toBeEnabled());
  // Checked now, and still the only one with this tool.
  expect(pick).toHaveValue(tracker.id);
  expect(screen.queryByText(/Could not check Work Jira/)).toBeNull();
  expect(list).toHaveBeenCalledTimes(2);
  await user.selectOptions(pick, tracker.id);
  expect(screen.getByRole('button', { name: 'Use this draft' })).toBeEnabled();
});

async function draftFixture(): Promise<{
  backend: ReturnType<typeof __setMockBackendForTests>;
  user: ReturnType<typeof userEvent.setup>;
  original: ReturnType<typeof createEmptyWorkflow>;
  profile: ReturnType<typeof createDefaultProfile>;
}> {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const original = createEmptyWorkflow('Client email');
  original.defaults = { repoDir: '/project', branch: 'private-feature' };
  const profile = await backend.saveAgentProfile({
    ...createDefaultProfile('codex'),
    name: 'Local planner',
    role: 'workflowGenerator',
  });
  const stored = await backend.saveWorkflow(original);
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    profiles: [profile],
    tools: [],
    preferences: [],
    pendingIntent: null,
    mcpServers: [],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
  });
  return { backend, user: userEvent.setup(), original, profile };
}

it('starts unrelated goals without saved inputs, refinement text, folders or branches', async () => {
  const { backend, user } = await draftFixture();
  localStorage.setItem('orchevia.genInputs.v1', 'client=Old client');
  localStorage.setItem('orchevia.genRepo.v1', '/old');
  const generate = vi
    .spyOn(backend, 'generateWorkflow')
    .mockResolvedValue(emptyPreview(createEmptyWorkflow('New')));
  render(<WorkflowsView />);
  await user.click(screen.getByRole('button', { name: '✦ Refine' }));
  await user.type(
    screen.getByLabelText('What should change? (optional)'),
    'Earlier instructions',
  );
  await user.click(screen.getByRole('button', { name: 'Close generator' }));
  await user.click(screen.getByRole('button', { name: '✦ Build with AI' }));
  const dialog = screen.getByRole('dialog', { name: 'Build with AI' });
  const goal = within(dialog).getByLabelText('Describe your work in your own words');
  expect(goal).toHaveValue('');
  expect(screen.getByLabelText('Folder of the project')).toHaveValue('');
  expect(screen.getByLabelText('Branch (optional)')).toHaveValue('');
  await user.type(goal, 'My new task');
  await user.click(within(dialog).getByRole('button', { name: '✦ Build it' }));
  await screen.findByText('Steps (0)');
  expect(generate).toHaveBeenCalledWith(
    expect.any(String),
    'My new task',
    {},
    undefined,
    expect.any(Object),
    // The ready actions of apps that possibly fit.
    expect.any(Array),
  );
});

it('keeps its options open while another folder is typed', async () => {
  const { user } = await draftFixture();
  render(<WorkflowsView />);
  await user.click(screen.getByRole('button', { name: '✦ Build with AI' }));
  const options = screen.getByText(/More options: a folder/);
  await user.click(options);
  const folder = screen.getByLabelText('Folder of the project');
  await user.type(folder, '/alpha');
  await user.clear(folder);
  expect(options.closest('details')).toHaveAttribute('open');
  await user.click(options);
  expect(options.closest('details')).not.toHaveAttribute('open');
});

it('drops a late branch result after changing folders or typing a branch', async () => {
  const { backend, user } = await draftFixture();
  let finish: (branch: string) => void = () => {};
  vi.spyOn(backend, 'gitCurrentBranch').mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(<WorkflowsView />);
  await user.click(screen.getByRole('button', { name: '✦ Build with AI' }));
  await user.click(screen.getByText(/More options: a folder/));
  const folder = screen.getByLabelText('Folder of the project');
  const branch = screen.getByLabelText('Branch (optional)');
  await user.type(folder, '/alpha');
  await user.click(screen.getByRole('button', { name: 'Take the current one' }));
  await user.type(branch, 'typed');
  await act(async () => {
    finish('late');
    await Promise.resolve();
  });
  expect(branch).toHaveValue('typed');
  await user.click(screen.getByRole('button', { name: 'Take the current one' }));
  await user.clear(folder);
  await act(async () => {
    finish('alpha');
    await Promise.resolve();
  });
  expect(branch).toHaveValue('');
});

it('counts the entire request before creating profiles and keeps invalid input feedback visible', async () => {
  const { backend, user } = await draftFixture();
  useAppStore.setState({
    profiles: [],
    tools: [{ id: 'claude', displayName: 'Claude', installed: true }],
  });
  const save = vi.spyOn(backend, 'saveAgentProfile');
  const generate = vi
    .spyOn(backend, 'generateWorkflow')
    .mockResolvedValue(emptyPreview(createEmptyWorkflow('OK')));
  render(<WorkflowsView />);
  await user.click(screen.getByRole('button', { name: '✦ Build with AI' }));
  const dialog = screen.getByRole('dialog', { name: 'Build with AI' });
  const submit = within(dialog).getByRole('button', { name: '✦ Build it' });
  const goal = screen.getByLabelText('Describe your work in your own words');
  await user.click(goal);
  await user.paste('x'.repeat(11980));
  await user.click(screen.getByText(/More options: a folder/));
  await user.click(screen.getByRole('button', { name: 'What it asks (optional)' }));
  const list = screen.getByLabelText(/One per line: NAME/);
  await user.type(list, 'invalid name');
  await user.click(submit);
  expect(save).not.toHaveBeenCalled();
  expect(dialog).toHaveTextContent(/invalid name/);
  await user.clear(list);
  await user.type(list, 'topic');
  await user.click(submit);
  expect(dialog).toHaveTextContent(/This is too long/);
  expect(save).not.toHaveBeenCalled();
  expect(generate).not.toHaveBeenCalled();
  await user.clear(goal);
  await user.click(goal);
  await user.paste('🌞'.repeat(6100));
  await user.click(submit);
  await waitFor(() => expect(generate).toHaveBeenCalledOnce());
});

it('shows new assignments and explicitly flags a changed full-access helper when refining', async () => {
  const { backend, user, original, profile } = await draftFixture();
  const other = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    name: 'Editor',
    permissionLevel: 'fullAccess',
  });
  const step: WorkflowNode = {
    id: 'write',
    label: 'Compose',
    type: 'agent',
    position: { x: 0, y: 100 },
    config: { agentProfileId: profile.id, prompt: 'Write' },
  };
  original.nodes.push(step);
  useAppStore.setState({
    profiles: [profile, other],
    workflows: [await backend.saveWorkflow(original)],
  });
  const altered = structuredClone(original);
  altered.nodes[2] = { ...step, config: { ...step.config, agentProfileId: other.id } };
  altered.nodes.push({ ...step, id: 'review', label: 'Check' });
  vi.spyOn(backend, 'generateWorkflow')
    .mockResolvedValueOnce(emptyPreview(structuredClone(original)))
    .mockResolvedValue(emptyPreview(altered));
  render(<WorkflowsView />);
  await user.click(screen.getByRole('button', { name: '✦ Refine' }));
  await user.click(screen.getByRole('button', { name: 'Show the changes' }));
  expect(await screen.findByText('No changes proposed.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Make these changes' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByLabelText('AI helper for Check')).toBeVisible();
  expect(screen.getByText(/Local planner → Editor/)).toBeVisible();
  expect(screen.getByText(/It may do everything on this computer/)).toBeVisible();
});

it('does not accept a draft whose selected helper was removed after preview', async () => {
  const { backend, user, writer, wf } = await reviewPersonalDraft();
  await user.selectOptions(screen.getByLabelText('AI helper for Write'), writer.id);
  await backend.deleteAgentProfile(writer.id);
  await user.click(screen.getByRole('button', { name: 'Use this draft' }));
  expect(await screen.findByText(/the AI changed for/i)).toBeVisible();
  expect(await backend.getWorkflow(wf.id)).toBeNull();
});

it('keeps the preview and remaining repair attempts when the request is too long', async () => {
  const { backend, user } = await draftFixture();
  const proposal = {
    ...emptyPreview(createEmptyWorkflow('Blocked')),
    blocking: ['Choose a command'],
  };
  const generate = vi.spyOn(backend, 'generateWorkflow').mockResolvedValue(proposal);
  render(<WorkflowsView />);
  await user.click(screen.getByRole('button', { name: '✦ Build with AI' }));
  const dialog = screen.getByRole('dialog', { name: 'Build with AI' });
  await user.type(
    within(dialog).getByLabelText('Describe your work in your own words'),
    'Do this',
  );
  await user.click(within(dialog).getByRole('button', { name: '✦ Build it' }));
  const repair = await within(dialog).findByRole('button', {
    name: 'Ask the AI to fix it',
  });
  const hint = within(dialog).getByLabelText(/What should be different\?/);
  await user.click(hint);
  await user.paste('x'.repeat(12000));
  await user.click(repair);
  expect(within(dialog).getByText(/characters too long/)).toBeVisible();
  expect(hint).toHaveValue('x'.repeat(12000));
  expect(repair).toHaveTextContent('Ask the AI to fix it');
  expect(generate).toHaveBeenCalledOnce();
});

it('rechecks a default helper even without touching the selections', async () => {
  const { backend, user, drafter, wf } = await reviewPersonalDraft();
  await backend.saveAgentProfile({ ...drafter, extraArgs: ['run', 'different'] });
  await user.click(screen.getByRole('button', { name: 'Use this draft' }));
  expect(await screen.findByText(/the AI changed for/i)).toBeVisible();
  expect(await backend.getWorkflow(wf.id)).toBeNull();
  expect(
    useAppStore.getState().profiles.find((p) => p.id === drafter.id)?.extraArgs,
  ).toEqual(['run', 'different']);
});

it('shows the full repair budget even if the blocking messages alone exceed it', async () => {
  const { backend, user } = await draftFixture();
  const generate = vi.spyOn(backend, 'generateWorkflow').mockResolvedValue({
    ...emptyPreview(createEmptyWorkflow('Blocked')),
    blocking: ['Choose a command'],
  });
  render(<WorkflowsView />);
  await user.click(screen.getByRole('button', { name: '✦ Build with AI' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Build with AI' }));
  const input = dialog.getByLabelText('Describe your work in your own words');
  await user.click(input);
  await user.paste('x'.repeat(11980));
  await user.click(dialog.getByRole('button', { name: '✦ Build it' }));
  expect(await dialog.findByText(/Go back and shorten what you wrote/)).toBeVisible();
  expect(dialog.getByRole('button', { name: 'Ask the AI to fix it' })).toBeDisabled();
  await user.click(dialog.getByRole('button', { name: 'Change what you wrote' }));
  expect(input).toHaveValue('x'.repeat(11980));
  expect(generate).toHaveBeenCalledOnce();
});

it('never auto-creates a profile for an existing step left without a helper by a refinement', async () => {
  const { backend, user, profile, original } = await draftFixture();
  const step: WorkflowNode = {
    id: 'write',
    type: 'agent',
    label: 'Compose',
    position: { x: 20, y: 40 },
    config: { agentProfileId: profile.id, prompt: 'Write' },
  };
  original.nodes.push(step);
  useAppStore.setState({ workflows: [await backend.saveWorkflow(original)] });
  const changed = structuredClone(original);
  changed.nodes[2] = { ...step, config: { agentRole: 'writer', prompt: 'Write' } };
  vi.spyOn(backend, 'generateWorkflow').mockResolvedValue({
    ...emptyPreview(changed),
    unmappedRoles: ['writer'],
  });
  render(<WorkflowsView />);
  await user.click(screen.getByRole('button', { name: '✦ Refine' }));
  await user.click(screen.getByRole('button', { name: 'Show the changes' }));
  expect(await screen.findByText(/Choose an AI in this step/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Make these changes' })).toBeEnabled();
  await user.click(screen.getByRole('button', { name: 'Make these changes' }));
  await waitFor(() => expect(screen.queryByText(/Choose an AI in this step/)).toBeNull());
  expect(await backend.listAgentProfiles()).toHaveLength(1);
});

it('keeps the request during a six-minute silent wait, cancellation and retry', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const generator = await backend.saveAgentProfile({
    ...createDefaultProfile('codex'),
    role: 'workflowGenerator',
  });
  const proposal = emptyPreview(createEmptyWorkflow('Ready after retry'));
  let reject: (reason: Error) => void = () => {};
  const generate = vi
    .spyOn(backend, 'generateWorkflow')
    .mockImplementationOnce(
      () =>
        new Promise<GenerationPreview>((_, failure) => {
          reject = failure;
        }),
    )
    .mockResolvedValue(proposal);
  const cancel = vi.spyOn(backend, 'cancelGeneration').mockImplementation(() => {
    reject(new Error('Generation cancelled.'));
    return Promise.resolve(true);
  });
  useAppStore.setState({
    workflows: [],
    activeWorkflowId: null,
    profiles: [generator],
    tools: [codexTool],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
  });
  render(<WorkflowsView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '✦ Build with AI' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Build with AI' }));
  const goal = dialog.getByLabelText('Describe your work in your own words');
  await user.type(goal, 'Summarize the report');
  vi.useFakeTimers();
  try {
    await act(async () => {
      dialog.getByRole('button', { name: '✦ Build it' }).click();
      await Promise.resolve();
    });
    const control = generate.mock.calls[0]?.[4];
    expect(control).toBeDefined();
    act(() => {
      control?.onProgress('tools');
    });
    expect(dialog.getByText('Checking connected apps')).toBeVisible();
    act(() => {
      vi.advanceTimersByTime(1000);
      control?.onProgress('model');
    });
    act(() => {
      vi.advanceTimersByTime(359000);
    });
    expect(dialog.getByText(/360s/)).toBeVisible();
    expect(
      dialog.getByText(/can think for many minutes before it answers/),
    ).toBeVisible();
    act(() => {
      control?.onProgress('output');
    });
    expect(dialog.getByText('Last answer 0s ago')).toBeVisible();
    const stop = dialog.getByRole('button', { name: 'Cancel generation' });
    expect(stop.closest('.modal-footer')).not.toBeNull();
    await act(async () => {
      stop.click();
      await Promise.resolve();
    });
    expect(cancel).toHaveBeenCalledWith(control?.requestId);
    expect(goal).toHaveValue('Summarize the report');
    expect(dialog.getByText(/What you wrote is still here/)).toBeVisible();
    await act(async () => {
      dialog.getByRole('button', { name: '✦ Build it' }).click();
      await Promise.resolve();
    });
    act(() => control?.onProgress('model'));
    expect(generate.mock.calls[1]?.[4]?.requestId).not.toBe(control?.requestId);
    expect(dialog.getByText(/Draft: Ready after retry/)).toBeVisible();
    expect(dialog.getByText(/Retry 1/)).toBeInTheDocument();
    expect(dialog.getByText(/359000 ms/)).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

it('labels live workflows by ID even with matching names and removes a stale badge', () => {
  __setMockBackendForTests();
  const definition = createEmptyWorkflow('Same name');
  const startedAt = new Date().toISOString();
  const workflow = {
    id: definition.id,
    name: definition.name,
    definition,
    createdAt: startedAt,
    updatedAt: startedAt,
  };
  const live = {
    id: 'active',
    workflowId: workflow.id,
    startedAt,
    status: 'running',
  } as const;
  useAppStore.setState({
    workflows: [workflow, { ...workflow, id: 'other' }],
    activeWorkflowId: null,
    overlayRunId: null,
    overlayWorkflow: null,
    runs: [{ id: 'recent', workflowId: 'other', startedAt, status: 'paused' }],
    activeRuns: [live, { ...live, id: 'second' }],
  });
  render(<WorkflowsView />);
  const list = within(screen.getByLabelText('Workflow list'));
  expect(list.getByRole('button', { name: /Same name Running \+1/ })).toBeInTheDocument();
  expect(list.getByRole('button', { name: /Same name Waiting/ })).toBeInTheDocument();
  act(() => {
    useAppStore.setState({ activeRuns: [], runs: [] });
  });
  expect(list.queryByText(/Running|Waiting/)).toBeNull();
});

it('starts an input-free workflow once with one click and keeps options in More', async () => {
  const backend = __setMockBackendForTests();
  const item = await backend.saveWorkflow(createEmptyWorkflow('Ready to start'));
  useAppStore.setState({
    workflows: [item],
    activeWorkflowId: item.id,
    profiles: [],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
    pendingIntent: null,
  });
  const run = vi.spyOn(backend, 'runWorkflow');
  render(<WorkflowsView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: '▶ Run' }));
  await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  // The version on the screen, so a later undo or save cannot replace it.
  expect(run).toHaveBeenCalledWith(item.id, {}, {}, item.updatedAt);
  await backend.saveWorkflow({ ...item.definition, name: 'Changed since' });
  await expect(backend.runWorkflow(item.id, {}, {}, item.updatedAt)).rejects.toThrow(
    'changed just before the start',
  );
  expect(screen.queryByRole('dialog', { name: /Start run/ })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'More workflow actions' }));
  expect(screen.getByRole('menuitem', { name: 'Run options…' })).toBeVisible();
});

it('keeps the workflow picker, run controls and inspector accessible on narrow screens', async () => {
  const media = Object.assign(new EventTarget(), { matches: true });
  vi.stubGlobal('matchMedia', () => media);
  try {
    const backend = __setMockBackendForTests();
    const first = await backend.saveWorkflow(createEmptyWorkflow('Release checks'));
    const second = await backend.saveWorkflow(createEmptyWorkflow('Documentation'));
    useAppStore.setState({
      workflows: [first, second],
      activeWorkflowId: first.id,
      overlayRunId: null,
      overlayWorkflow: null,
      profiles: [],
      validation: [],
    });
    const user = userEvent.setup();
    render(<WorkflowsView />);
    expect(screen.getByRole('button', { name: /▶ Run/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Build with AI/ })).toBeEnabled();
    await user.click(
      screen.getByRole('button', { name: /Choose workflow.*Release checks/ }),
    );
    const picker = screen.getByRole('dialog', { name: 'Choose workflow' });
    await user.click(within(picker).getByRole('button', { name: /Documentation/ }));
    expect(useAppStore.getState().activeWorkflowId).toBe(second.id);
    expect(screen.queryByRole('dialog', { name: 'Choose workflow' })).toBeNull();
    await user.click(screen.getByRole('radio', { name: 'Details' }));
    expect(screen.getByRole('radio', { name: 'Details' })).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'More workflow actions' }));
    for (const name of [
      'New workflow',
      'Build with AI',
      'Refine',
      'Rehearse',
      'Run options…',
    ]) {
      expect(screen.getByRole('menuitem', { name })).toBeEnabled();
    }
    await user.keyboard('{Escape}');
    act(() => useAppStore.getState().selectWorkflow(first.id));
    expect(screen.getByRole('radio', { name: 'Steps' })).toBeChecked();
    act(() => {
      media.matches = false;
      media.dispatchEvent(new Event('change'));
    });
    expect(screen.queryByRole('radio', { name: 'Details' })).toBeNull();
    expect(screen.getByRole('button', { name: '✦ Refine' })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Release checks/ })).toBeVisible();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('says what deleting a workflow does to those that run it', async () => {
  const backend = __setMockBackendForTests();
  const leaf = { ...createEmptyWorkflow('Leaf'), id: 'leaf' };
  await backend.saveWorkflow(leaf);
  const above = createEmptyWorkflow('Top');
  above.nodes.push({
    id: 'run',
    type: 'workflow',
    position: { x: 0, y: 0 },
    config: { workflowId: 'leaf' },
  });
  await backend.saveWorkflow({ ...above, id: 'top' });
  useAppStore.setState({
    workflows: await backend.listWorkflows(),
    activeWorkflowId: 'leaf',
    validation: [],
    overlayRunId: null,
  });
  render(
    <>
      <WorkflowsView />
      <ConfirmHost />
    </>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'More workflow actions' }));
  await user.click(screen.getByRole('menuitem', { name: 'Delete workflow…' }));
  expect(
    await screen.findByText(
      /A step of 'Top' runs it: that workflow cannot run until you choose another one/,
    ),
  ).toBeInTheDocument();
});

it('suggests the saved workflow a drafted step names and says what it still needs', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const drafter = await backend.saveAgentProfile({
    ...createDefaultProfile('codex'),
    role: 'workflowGenerator',
  });
  const report = createEmptyWorkflow('Weekly report');
  report.inputs = [{ name: 'team', required: true }];
  const saved = [
    await backend.saveWorkflow(report),
    await backend.saveWorkflow(createEmptyWorkflow('Clean up')),
  ];
  const wf = createEmptyWorkflow('Monday');
  wf.nodes.push({
    id: 'report',
    type: 'workflow',
    label: 'Report',
    position: { x: 0, y: 0 },
    config: {},
  });
  const generate = vi.spyOn(backend, 'generateWorkflow').mockResolvedValue({
    ...emptyPreview(wf),
    stepWorkflows: { report: 'weekly report' },
    setupNeeded: ['Report: Choose the workflow this step runs.'],
    issues: [
      {
        code: 'nested-workflow-required',
        nodeId: 'report',
        message: 'Choose the workflow this step runs.',
        severity: 'error',
      },
    ],
  });
  useAppStore.setState({
    workflows: saved,
    activeWorkflowId: null,
    profiles: [drafter],
    tools: [{ id: 'codex', displayName: 'Codex', installed: true }],
    preferences: [],
    mcpServers: [],
    overlayRunId: null,
    overlayWorkflow: null,
    validation: [],
  });
  render(<WorkflowsView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Build with AI/ }));
  expect(screen.getByText(/The draft can use your 2 saved workflows/)).toBeVisible();
  await user.type(
    screen.getByLabelText('Describe your work in your own words'),
    'Send the weekly report of my team',
  );
  expect(screen.getByRole('button', { name: 'Open: Weekly report' })).toBeVisible();
  await user.click(
    within(screen.getByRole('dialog', { name: 'Build with AI' })).getByRole('button', {
      name: '✦ Build it',
    }),
  );
  const pick = await screen.findByLabelText('Workflow for Report');
  expect(generate).toHaveBeenCalledTimes(1);
  expect(pick).toHaveValue(report.id);
  expect(screen.getByText(/team/, { selector: 'small' })).toBeVisible();
  await user.selectOptions(pick, 'Clean up');
  expect(screen.queryByText('Chosen by the draft, by its name.')).toBeNull();
  // Someone edits it before this draft is accepted.
  const cleanUp = saved[1]!.definition;
  await backend.saveWorkflow({
    ...cleanUp,
    inputs: [{ name: 'folder', required: true }],
  });
  await user.click(screen.getByRole('button', { name: 'Use this draft' }));
  expect(
    await screen.findByText(/The workflow to run changed for “Report”/),
  ).toBeVisible();
  expect(await backend.getWorkflow(wf.id)).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Use this draft' }));
  await waitFor(async () =>
    expect(
      (await backend.getWorkflow(wf.id))?.definition.nodes.find((n) => n.id === 'report')
        ?.config.workflowId,
    ).toBe(saved[1]?.id),
  );
});

it('follows a run on the canvas and stops looking once it ended', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const stored = await backend.saveWorkflow(createEmptyWorkflow('Followed'));
  const run = {
    id: 'run',
    workflowId: stored.id,
    status: 'running' as const,
    startedAt: '2026-12-23T10:00:00Z',
  };
  useAppStore.setState({
    workflows: [stored],
    activeWorkflowId: stored.id,
    runs: [run],
    overlayRunId: run.id,
    overlayWorkflow: stored.definition,
    overlayResults: [],
    validation: [],
  });
  const read = vi.spyOn(backend, 'getRunResults').mockResolvedValue([]);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    render(<WorkflowsView />);
    act(() => void vi.advanceTimersByTime(3000));
    expect(read).toHaveBeenCalledTimes(2);
    // Until it has the last results, then never again.
    read.mockRejectedValueOnce(new Error('The computer is busy.'));
    act(() => useAppStore.setState({ runs: [{ ...run, status: 'succeeded' }] }));
    expect(await screen.findByText(/The computer is busy/)).toBeVisible();
    expect(read).toHaveBeenCalledTimes(3);
    await act(async () => void (await vi.advanceTimersByTimeAsync(1500)));
    expect(read).toHaveBeenCalledTimes(4);
    await act(async () => void (await vi.advanceTimersByTimeAsync(15_000)));
    expect(read).toHaveBeenCalledTimes(4);
  } finally {
    vi.useRealTimers();
    useAppStore.setState({ overlayRunId: null, overlayWorkflow: null, runs: [] });
  }
});

it.each(['before', 'after'])(
  'opens a rehearsal and the examples when they are asked for %s the page is open',
  async (when) => {
    const backend = __setMockBackendForTests();
    const workflow = createEmptyWorkflow('Try me');
    workflow.nodes.splice(1, 0, {
      id: 'get',
      type: 'http',
      position: { x: 0, y: 0 },
      config: { http: { method: 'get', url: 'https://example.com' } },
    });
    await backend.saveWorkflow(workflow);
    const stored = await backend.getWorkflow(workflow.id);
    if (stored === null) throw new Error('Not saved');
    useAppStore.setState({
      workflows: [stored],
      activeWorkflowId: workflow.id,
      selectedNodeId: null,
      overlayRunId: null,
      overlayWorkflow: null,
      pendingIntent: null,
    });
    const ask = (kind: 'rehearse' | 'examples'): (() => void) => {
      if (when === 'before') useAppStore.setState({ pendingIntent: { kind } });
      const { unmount } = render(<WorkflowsView />);
      if (when === 'after') act(() => useAppStore.getState().setPendingIntent({ kind }));
      return unmount;
    };
    const unmount = ask('rehearse');
    expect(await screen.findByRole('dialog', { name: /^Rehearse/ })).toBeVisible();
    expect(useAppStore.getState().pendingIntent).toBeNull();
    unmount();
    ask('examples');
    expect(
      await screen.findByRole('complementary', { name: 'Examples and tests' }),
    ).toBeVisible();
    expect(useAppStore.getState().pendingIntent).toBeNull();
  },
);
