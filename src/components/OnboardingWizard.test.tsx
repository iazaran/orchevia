import { afterEach, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { OnboardingWizard } from './OnboardingWizard';
import { __setMockBackendForTests } from '../lib/backend';
import { useAppStore } from '../store';
import { createDefaultProfile } from '../lib/agents';
import { MCP_PRESETS } from '../lib/integrations';

afterEach(() => vi.restoreAllMocks());

it('can start with only OpenCode installed', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  useAppStore.setState({
    profiles: [],
    tools: [{ id: 'opencode', displayName: 'OpenCode', installed: true }],
    githubState: null,
  });
  vi.spyOn(useAppStore.getState(), 'refreshAll').mockResolvedValue(undefined);
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  for (let i = 0; i < 2; i++)
    await user.click(screen.getByRole('button', { name: 'Next' }));
  expect(screen.getByLabelText('Assistance CLI')).toHaveValue('opencode');
  expect(screen.getByLabelText('Assistance model')).toHaveValue('');
  await user.click(screen.getByRole('button', { name: 'Create recommended profiles' }));
  // One per kind of work, plus workflow assistance, all on the CLI found here.
  await waitFor(async () => expect(await backend.listAgentProfiles()).toHaveLength(11));
  const made = await backend.listAgentProfiles();
  expect(made.every((profile) => profile.adapter === 'opencode')).toBe(true);
  expect(made.map((profile) => profile.name)).toEqual(
    expect.arrayContaining([
      'OpenCode — Maker',
      'OpenCode — Writer',
      'OpenCode — Researcher',
      'OpenCode — Analyst',
      'OpenCode — Designer',
    ]),
  );
});
it('creates both reviewers even when their CLIs are unavailable', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const save = vi.spyOn(backend, 'saveAgentProfile');
  useAppStore.setState({ profiles: [], tools: [], githubState: null });
  vi.spyOn(useAppStore.getState(), 'refreshAll').mockResolvedValue(undefined);
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  for (let i = 0; i < 2; i++)
    await user.click(screen.getByRole('button', { name: 'Next' }));
  await user.click(screen.getByRole('button', { name: 'Create recommended profiles' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(12));
  // Codex makes the images: its image tool makes real ones.
  expect(save.mock.calls.map(([profile]) => profile)).toContainEqual(
    expect.objectContaining({ name: 'Codex — Designer', role: 'designer' }),
  );
  expect(
    save.mock.calls.find(([profile]) => profile.role === 'designer')?.[0],
  ).not.toHaveProperty('model');
  expect(save.mock.calls.map(([profile]) => profile)).toContainEqual(
    expect.objectContaining({
      name: 'Claude — General purpose',
      adapter: 'claude',
      model: 'opus',
      effort: 'medium',
    }),
  );
  expect(
    save.mock.calls
      .filter(([profile]) => profile.role === 'deepReview')
      .map(([profile]) => profile.adapter),
  ).toEqual(['claude', 'codex']);
});

it('sets a configurable assistance profile', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  useAppStore.setState({ profiles: [], tools: [], githubState: null });
  vi.spyOn(useAppStore.getState(), 'refreshAll').mockResolvedValue(undefined);
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  for (let i = 0; i < 2; i++)
    await user.click(screen.getByRole('button', { name: 'Next' }));
  await user.selectOptions(screen.getByLabelText('Assistance CLI'), 'codex');
  await user.clear(screen.getByLabelText('Assistance model'));
  await user.type(screen.getByLabelText('Assistance model'), 'my-model');
  await user.click(screen.getByRole('button', { name: 'Create recommended profiles' }));
  await waitFor(async () =>
    expect(await backend.getSetting('workflow.assistanceProfileId')).toBeTruthy(),
  );
  const assistant = (await backend.listAgentProfiles()).find(
    (p) => p.role === 'workflowAssistance',
  );
  expect(assistant).toMatchObject({
    adapter: 'codex',
    model: 'my-model',
    effort: 'high',
  });
});

it('can choose an existing assistance profile and preserves all its settings', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const existing = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    name: 'My existing assistant',
    role: 'workflowAssistance',
    model: 'custom-model',
    effort: 'low',
    extraArgs: ['--verbose'],
  });
  useAppStore.setState({ profiles: [existing], tools: [], githubState: null });
  vi.spyOn(useAppStore.getState(), 'refreshAll').mockResolvedValue(undefined);
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  for (let i = 0; i < 2; i++)
    await user.click(screen.getByRole('button', { name: 'Next' }));
  await user.selectOptions(
    screen.getByLabelText('Default workflow assistance profile'),
    existing.id,
  );
  await user.click(screen.getByRole('button', { name: 'Create recommended profiles' }));
  await waitFor(async () =>
    expect(await backend.getSetting('workflow.assistanceProfileId')).toBe(existing.id),
  );
  expect((await backend.listAgentProfiles()).find((p) => p.id === existing.id)).toEqual(
    existing,
  );
  expect(
    (await backend.listAgentProfiles()).filter((p) => p.role === 'workflowAssistance'),
  ).toHaveLength(1);
});

it('asks once in setup whether agents work without asking', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const own = {
    ...createDefaultProfile('claude'),
    name: 'Implementer',
    permissionLevel: 'allowedTools' as const,
    allowedTools: ['Edit'],
  };
  await backend.saveAgentProfile(own);
  useAppStore.setState({
    profiles: [own],
    tools: [],
    githubState: null,
    agentPermissionDefault: null,
  });
  vi.spyOn(useAppStore.getState(), 'refreshAll').mockResolvedValue(undefined);
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  for (let i = 0; i < 3; i++)
    await user.click(screen.getByRole('button', { name: 'Next' }));
  expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('4/8: Permissions');
  expect(screen.getByText(/Not chosen yet/)).toBeInTheDocument();
  await user.click(
    screen.getByRole('radio', { name: /Let agents work without asking \(full access\)/ }),
  );
  await waitFor(async () =>
    expect(await backend.getSetting('agents.permissionDefault')).toBe('fullAccess'),
  );
  expect(useAppStore.getState().agentPermissionDefault).toBe('fullAccess');
  // A profile with its own level is listed, and can follow the choice too.
  expect(
    screen.getByRole('list', { name: 'Profiles with their own level' }),
  ).toHaveTextContent('Implementer');
  await user.click(
    screen.getByRole('button', { name: 'Make it follow the app default' }),
  );
  await waitFor(async () =>
    expect((await backend.listAgentProfiles())[0]?.permissionLevel).toBe('appDefault'),
  );
  useAppStore.setState({ agentPermissionDefault: null });
});

it('asks after permissions what agents may use from the user’s own setup', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const detect = vi.spyOn(backend, 'detectAgentAbilities');
  useAppStore.setState({
    profiles: [],
    tools: [{ id: 'claude', displayName: 'Claude Code', installed: true }],
    githubState: null,
    agentPermissionDefault: 'cliSettings',
    agentAbilities: { browser: false },
    hostAbilities: {},
  });
  vi.spyOn(useAppStore.getState(), 'refreshAll').mockResolvedValue(undefined);
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  for (let i = 0; i < 4; i++)
    await user.click(screen.getByRole('button', { name: 'Next' }));
  expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('5/8: Abilities');
  // Nothing runs until the user asks.
  expect(detect).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Find what my agents can use' }));
  expect(detect).toHaveBeenCalledWith('claude');
  expect(
    await screen.findByRole('list', { name: 'Claude Code connectors' }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole('switch', { name: 'Let workflow steps use my browser' }),
  ).toHaveAttribute('aria-checked', 'false');
});

it('jumps to any step from the progress list', async () => {
  localStorage.clear();
  __setMockBackendForTests();
  useAppStore.setState({ profiles: [], tools: [], githubState: null });
  vi.spyOn(useAppStore.getState(), 'refreshAll').mockResolvedValue(undefined);
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 6: Connect' }));
  expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('6/8: Connect');
  expect(screen.getByRole('button', { name: 'Step 6: Connect' })).toHaveAttribute(
    'aria-current',
    'step',
  );
  await user.click(screen.getByRole('button', { name: 'Back' }));
  expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('5/8: Abilities');
});

it('adds an MCP server from a ready-made setup without leaving the wizard', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  useAppStore.setState({
    profiles: [],
    tools: [],
    mcpServers: [],
    githubState: { installed: true, authenticated: false },
  });
  vi.spyOn(useAppStore.getState(), 'refreshAll').mockResolvedValue(undefined);
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 6: Connect' }));
  // GitHub: signed out, with the command to sign in and a way to look again.
  expect(screen.getByText('Not signed in')).toBeInTheDocument();
  expect(screen.getByText('gh auth login')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Check again' })).toBeEnabled();
  const preset = MCP_PRESETS.find((p) => p.placeholder === undefined);
  if (preset === undefined) throw new Error('needs a setup without a placeholder');
  await user.click(screen.getByRole('button', { name: '+ Add an MCP server' }));
  await user.click(screen.getByRole('button', { name: `Set up ${preset.name}` }));
  expect(screen.getByLabelText('Name')).toHaveValue(preset.name);
  await user.click(screen.getByRole('button', { name: 'Save server' }));
  await waitFor(async () => expect(await backend.listMcpServers()).toHaveLength(1));
  expect(await screen.findByRole('button', { name: 'Check server' })).toBeEnabled();
  expect(screen.getByText(/Saved '.*'\. Choose Check server/)).toBeInTheDocument();
});

it('turns desktop alerts on from the Workspace step', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  useAppStore.setState({ profiles: [], tools: [], githubState: null });
  vi.spyOn(useAppStore.getState(), 'refreshAll').mockResolvedValue(undefined);
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 7: Workspace' }));
  expect(screen.getByLabelText(/Workspace folder/)).toBeInTheDocument();
  const alerts = screen.getByRole('switch', {
    name: 'Also send system desktop notifications',
  });
  await waitFor(() => expect(alerts).toBeEnabled());
  await user.click(alerts);
  await waitFor(async () =>
    expect(await backend.getSetting('notifications.os')).toBe('1'),
  );
});

it('creates and opens the First Workflow from the last step', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  useAppStore.setState({ profiles: [], tools: [], githubState: null, view: 'home' });
  vi.spyOn(useAppStore.getState(), 'refreshAll').mockResolvedValue(undefined);
  const onClose = vi.fn();
  render(<OnboardingWizard onClose={onClose} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 8: Start' }));
  // Drafting needs an agent profile first.
  expect(screen.getByRole('button', { name: 'Draft a workflow' })).toBeDisabled();
  const before = (await backend.listWorkflows()).length;
  await user.click(screen.getByRole('button', { name: 'Create and open it' }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  const workflows = await backend.listWorkflows();
  expect(workflows).toHaveLength(before + 1);
  expect(await backend.getSetting('onboarding.completed')).toBe('1');
  expect(useAppStore.getState().view).toBe('workflows');
  expect(useAppStore.getState().activeWorkflowId).toBe(
    workflows.find((w) => w.name === 'First Workflow')?.id,
  );
});

it('hands a goal to Workflows to draft', async () => {
  localStorage.clear();
  __setMockBackendForTests();
  useAppStore.setState({
    profiles: [createDefaultProfile('claude')],
    tools: [],
    githubState: null,
    view: 'home',
    pendingIntent: null,
  });
  vi.spyOn(useAppStore.getState(), 'refreshAll').mockResolvedValue(undefined);
  const onClose = vi.fn();
  render(<OnboardingWizard onClose={onClose} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 8: Start' }));
  await user.type(screen.getByLabelText('What you want done'), 'Summarize my notes');
  await user.click(screen.getByRole('button', { name: 'Draft a workflow' }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(useAppStore.getState().pendingIntent).toEqual({
    kind: 'generate',
    goal: 'Summarize my notes',
  });
  expect(useAppStore.getState().view).toBe('workflows');
});
