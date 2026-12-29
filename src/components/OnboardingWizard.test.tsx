import { codexTool } from '../test/cli-models';
import { afterEach, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { OnboardingWizard } from './OnboardingWizard';
import { ConfirmHost } from './ConfirmDialog';
import * as backendModule from '../lib/backend';
import { __setMockBackendForTests } from '../lib/backend';
import { useAppStore } from '../store';
import { CUSTOM_CLI_PRESETS, createDefaultProfile, presetToolId } from '../lib/agents';
import { MCP_PRESETS } from '../lib/integrations';
import { builtinTemplates } from '../lib/templates';
import { WHATS_NEW, WHATS_NEW_SETTING } from '../lib/whats-new';
import {
  PERSONAL_SETTING,
  demoWorkSignals,
  parsePersonalProfile,
  type WorkSignals,
} from '../lib/personal';

afterEach(() => vi.restoreAllMocks());

type StoreState = Partial<ReturnType<typeof useAppStore.getState>>;

/** A fresh mock backend and store; the wizard reads tools and profiles from it. */
function setup(state: StoreState = {}): ReturnType<typeof __setMockBackendForTests> {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  useAppStore.setState({
    profiles: [],
    tools: [],
    githubState: null,
    mcpServers: [],
    workflows: [],
    builtinTemplates: builtinTemplates(),
    knownFolders: [],
    ...state,
  });
  vi.spyOn(useAppStore.getState(), 'refreshAll').mockImplementation(async () => {
    useAppStore.setState({ profiles: await backend.listAgentProfiles() });
  });
  vi.spyOn(useAppStore.getState(), 'refreshWorkflows').mockImplementation(async () => {
    useAppStore.setState({ workflows: await backend.listWorkflows() });
  });
  return backend;
}

/** The step's question: the wizard's first level-2 heading. */
const heading = (): HTMLElement => {
  const first = screen.getAllByRole('heading', { level: 2 })[0];
  if (first === undefined) throw new Error('no step heading');
  return first;
};

it('explains both views on Welcome and lets people change them without leaving setup', async () => {
  setup();
  const user = userEvent.setup();
  render(<OnboardingWizard onClose={() => {}} />);
  const view = screen.getByRole('radiogroup', { name: 'How much to show' });
  expect(screen.getByText(/Switch any time/)).toBeVisible();
  await user.click(within(view).getByRole('radio', { name: 'Simple' }));
  await user.keyboard('{ArrowRight}');
  expect(within(view).getByRole('radio', { name: 'Advanced' })).toBeChecked();
  expect(heading()).toHaveTextContent('Make Orchevia yours');
});

it('shows the current step once, and jumps to any step', async () => {
  setup();
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  expect(heading()).toHaveTextContent('Make Orchevia yours');
  await user.click(screen.getByRole('button', { name: 'Get started' }));
  expect(heading()).toHaveTextContent('What kind of work do you do?');
  await user.click(screen.getByRole('button', { name: 'Step 6: Apps' }));
  expect(heading()).toHaveTextContent('Connect the apps you use');
  const steps = screen.getByRole('list', { name: 'Setup steps' });
  // One marker for the current step: aria-current on its button only.
  expect(within(steps).getAllByRole('button', { current: 'step' })).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Step 6: Apps' })).toHaveAttribute(
    'aria-current',
    'step',
  );
  await user.click(screen.getByRole('button', { name: 'Back' }));
  expect(heading()).toHaveTextContent('How much may your AI do on its own?');
});

it('picks the topics of the work chosen, until the person picks their own', async () => {
  setup();
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 2: Your work' }));
  await user.click(screen.getByRole('button', { name: /YouTuber or creator/ }));
  const topics = screen.getByRole('group', { name: 'What you want help with' });
  expect(within(topics).getByRole('button', { name: /Video/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await user.click(within(topics).getByRole('button', { name: /Video/ }));
  await user.click(screen.getByRole('button', { name: /Travel agent or tour leader/ }));
  // The person's own pick stays.
  expect(within(topics).getByRole('button', { name: /Video/ })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
});

it('looks at the history only when asked, and suggests from it', async () => {
  const backend = setup();
  const scan = vi.spyOn(backend, 'scanWorkSignals');
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 2: Your work' }));
  expect(scan).not.toHaveBeenCalled();
  expect(screen.getByRole('checkbox', { name: /My terminal history/ })).not.toBeChecked();
  await user.click(screen.getByRole('button', { name: 'Suggest from my history' }));
  expect(scan).toHaveBeenCalledWith({ aiHistory: true, shellHistory: false });
  expect(
    await screen.findByRole('list', { name: 'What your history is mostly about' }),
  ).toHaveTextContent('Video');
  expect(screen.getByRole('button', { name: /YouTuber or creator/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

it('explains the CLI of each AI the person pays for', async () => {
  setup({ tools: [{ id: 'claude', displayName: 'Claude Code', installed: true }] });
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 3: Your AI' }));
  // What is installed here counts as chosen.
  expect(screen.getByRole('button', { name: /^Claude/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(
    screen.getByRole('heading', { name: 'Claude: Claude Code' }),
  ).toBeInTheDocument();
  expect(screen.getByText('Installed')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: /^ChatGPT/ }));
  const codex = screen.getByRole('region', { name: 'ChatGPT: Codex' });
  expect(within(codex).getByText('npm install -g @openai/codex')).toBeInTheDocument();
  expect(within(codex).getByText(/Needs Node\.js/)).toBeInTheDocument();
  expect(within(codex).getByRole('button', { name: 'Copy “codex login”' })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'What does that mean for me?' }));
  expect(screen.getByText(/Check your plan/)).toBeInTheDocument();
});

it('explains setup for the connected computer, not for the browser', async () => {
  for (const [browser, platform, terminal, install] of [
    ['Win32', 'linux', /Ctrl\+Alt\+T/, /^curl .*claude\.ai/],
    ['Linux x86_64', 'windows', /Open PowerShell/, /^irm .*claude\.ai/],
  ] as const) {
    const backend = setup({ githubState: { installed: false, authenticated: false } });
    const info = await backend.desktopInfo();
    let answer: (() => void) | undefined;
    vi.spyOn(backend, 'desktopInfo').mockReturnValue(
      new Promise((resolve) => {
        answer = () => {
          resolve({ ...info, platform });
        };
      }),
    );
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue(browser);
    vi.spyOn(backendModule, 'pairedBrowser').mockReturnValue(
      {} as backendModule.PairedBrowser,
    );
    const { unmount } = render(<OnboardingWizard onClose={() => {}} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Step 2: Your work' }));
    await user.click(screen.getByRole('button', { name: /^Developer/ }));
    await user.click(screen.getByRole('button', { name: 'Step 3: Your AI' }));
    await user.click(screen.getByRole('button', { name: /^Claude/ }));
    const card = within(screen.getByRole('region', { name: 'Claude: Claude Code' }));
    expect(card.getByText(/^Follow the instructions on the site of/)).toBeVisible();
    act(() => answer?.());
    expect(await card.findByText(terminal)).toBeVisible();
    expect(card.getByText(install)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Step 6: Apps' }));
    expect(
      await screen.findByText(
        platform === 'linux' ? /apt install gh/ : /winget .*GitHub/,
      ),
    ).toBeVisible();
    unmount();
  }
});

it('sets up helpers and ready-made workflows for the work chosen', async () => {
  const backend = setup({
    tools: [{ id: 'claude', displayName: 'Claude Code', installed: true }],
  });
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 2: Your work' }));
  await user.click(screen.getByRole('button', { name: /YouTuber or creator/ }));
  await user.click(screen.getByRole('button', { name: 'Step 4: Your setup' }));
  expect(screen.getByText('YouTuber or creator')).toBeInTheDocument();
  const ready = screen.getByRole('region', { name: 'Ready-made workflows' });
  const checked = within(ready)
    .getAllByRole('checkbox')
    .filter((box) => (box as HTMLInputElement).checked);
  expect(checked.length).toBeGreaterThan(0);
  const ideas = screen.getByRole('region', { name: 'Made for you by your AI' });
  const firstIdea = within(ideas).getAllByRole('checkbox')[0];
  if (firstIdea === undefined) throw new Error('needs an idea');
  await user.click(firstIdea);
  const beforeIds = new Set((await backend.listWorkflows()).map((w) => w.id));
  await user.click(screen.getByRole('button', { name: 'Set it up' }));
  await waitFor(async () =>
    expect(await backend.listWorkflows()).toHaveLength(beforeIds.size + checked.length),
  );
  const profiles = await backend.listAgentProfiles();
  expect(profiles.every((p) => p.adapter === 'claude')).toBe(true);
  expect(profiles.map((p) => p.role)).toEqual(
    expect.arrayContaining(['designer', 'writer', 'workflowGenerator']),
  );
  // Every added workflow has its AI steps wired to a profile.
  const added = (await backend.listWorkflows()).filter((w) => !beforeIds.has(w.id));
  expect(added).toHaveLength(checked.length);
  for (const workflow of added)
    for (const node of workflow.definition.nodes.filter((n) => n.type === 'agent'))
      expect(profiles.map((p) => p.id)).toContain(node.config.agentProfileId);
  const saved = parsePersonalProfile(await backend.getSetting(PERSONAL_SETTING));
  expect(saved?.roles).toEqual(['creator']);
  expect(saved?.ideas.length).toBeGreaterThan(0);
  expect(saved?.ideas).not.toContain(firstIdea.parentElement?.textContent);
  expect(await screen.findByText(/workflows and \d+ helpers added/)).toBeInTheDocument();
  // Pressing again adds no second copy and keeps what was added.
  const profileCount = profiles.length;
  await user.click(screen.getByRole('button', { name: 'Set up again' }));
  expect(
    await screen.findByText('Everything here was already set up.'),
  ).toBeInTheDocument();
  expect(await backend.listWorkflows()).toHaveLength(beforeIds.size + checked.length);
  expect(await backend.listAgentProfiles()).toHaveLength(profileCount);
  expect(
    screen.getByText(`${String(checked.length)} workflows and`, { exact: false }),
  ).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Step 5: Safety' }));
  await user.click(screen.getByRole('button', { name: 'Step 7: Ready' }));
  for (const workflow of added)
    expect(screen.getByRole('button', { name: `Open ${workflow.name}` })).toBeEnabled();
});

it('offers the same jobs on every chosen AI and reuses each saved role independently', async () => {
  const backend = setup({
    tools: [
      { id: 'claude', displayName: 'Claude Code', installed: true },
      codexTool,
      { id: 'gemini', displayName: 'Gemini CLI', installed: true },
      { id: 'cli-copilot', displayName: 'GitHub Copilot CLI', installed: true },
      { id: 'cli-ollama', displayName: 'Ollama', installed: true },
    ],
  });
  const saved = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    name: 'My planner',
    role: 'planning',
    model: 'my-model',
  });
  useAppStore.setState({ profiles: [saved] });
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 4: Your setup' }));
  await user.click(screen.getByText('What will each helper do?'));
  const plan = screen.getByRole('region', { name: 'AI helpers' });
  expect(plan).toHaveTextContent('Codex — Planner (gpt-6.3-astra)');
  expect(plan).toHaveTextContent('Gemini CLI — Planner');
  expect(
    screen.getByRole('button', { name: 'Set it up' }).closest('.modal-footer'),
  ).not.toBeNull();
  expect(plan).toHaveTextContent('GitHub Copilot CLI — Planner');
  expect(plan).toHaveTextContent('Ollama (local models) — Planner (gemma4) · Text only');
  expect(plan).toHaveTextContent('My planner (Claude Code · my-model)');
  await user.click(screen.getByRole('button', { name: 'Set it up' }));
  const again = await screen.findByRole('button', { name: 'Set up again' });
  const all = await backend.listAgentProfiles();
  expect(all.filter((p) => p.adapter === 'claude' && p.role === 'planning')).toEqual([
    saved,
  ]);
  const roles = (id: string): (string | undefined)[] =>
    all
      .filter((p) => (p.executable ?? p.adapter) === id)
      .map((p) => p.role)
      .sort();
  for (const id of ['codex', 'gemini', 'copilot', 'ollama']) {
    expect(roles(id)).toEqual(roles('claude'));
  }
  expect(roles('ollama')).toContain('planning');
  expect(all.find((p) => p.name === 'Codex — Planner')?.model).toBe('gpt-6.3-astra');
  await user.click(again);
  await waitFor(() => expect(again).toBeEnabled());
  expect(await backend.listAgentProfiles()).toEqual(all);
});

it('can set up with only OpenCode installed', async () => {
  const backend = setup({
    tools: [{ id: 'opencode', displayName: 'OpenCode', installed: true }],
  });
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 4: Your setup' }));
  await user.click(screen.getByRole('button', { name: 'Set it up' }));
  await waitFor(async () =>
    expect((await backend.listAgentProfiles()).length).toBeGreaterThan(3),
  );
  const made = await backend.listAgentProfiles();
  expect(made.every((p) => p.adapter === 'opencode')).toBe(true);
  expect(made.map((p) => p.name)).toContain('OpenCode — Planner');
});

it('makes the helpers from the Copilot CLI when that is the only AI', async () => {
  const backend = setup();
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 3: Your AI' }));
  await user.click(screen.getByRole('button', { name: /^GitHub Copilot/ }));
  await user.click(screen.getByRole('button', { name: 'Next' }));
  await user.click(screen.getByRole('button', { name: 'Set it up' }));
  await waitFor(async () =>
    expect((await backend.listAgentProfiles()).length).toBeGreaterThan(2),
  );
  const made = await backend.listAgentProfiles();
  expect(made.every((p) => p.adapter === 'custom' && p.executable === 'copilot')).toBe(
    true,
  );
});

it('keeps an existing profile and only adds what is missing', async () => {
  const backend = setup({
    tools: [{ id: 'claude', displayName: 'Claude Code', installed: true }],
  });
  const existing = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    name: 'My planner',
    role: 'planning',
    model: 'custom-model',
    extraArgs: ['--verbose'],
  });
  useAppStore.setState({ profiles: [existing] });
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 4: Your setup' }));
  expect(
    within(screen.getByRole('region', { name: 'AI helpers' })).getByText(
      /already set up/,
    ),
  ).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Set it up' }));
  await waitFor(async () =>
    expect((await backend.listAgentProfiles()).length).toBeGreaterThan(1),
  );
  const all = await backend.listAgentProfiles();
  expect(all.find((p) => p.id === existing.id)).toEqual(existing);
  expect(all.filter((p) => p.role === 'planning')).toHaveLength(1);
});

it('starts from the answers saved last time', async () => {
  const backend = setup();
  await backend.setSetting(
    PERSONAL_SETTING,
    JSON.stringify({ roles: ['travel'], tasks: ['travel'], apps: [], ideas: [] }),
  );
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 2: Your work' }));
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: /Travel agent or tour leader/ }),
    ).toHaveAttribute('aria-pressed', 'true'),
  );
});

it('asks once in setup whether agents work without asking', async () => {
  const backend = setup({ agentPermissionDefault: null });
  const own = {
    ...createDefaultProfile('claude'),
    name: 'Implementer',
    permissionLevel: 'allowedTools' as const,
    allowedTools: ['Edit'],
  };
  await backend.saveAgentProfile(own);
  useAppStore.setState({ profiles: [own] });
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 5: Safety' }));
  expect(screen.getByText(/You have not chosen yet/)).toBeInTheDocument();
  await user.click(screen.getByRole('radio', { name: /Allow everything, always/ }));
  await waitFor(async () =>
    expect(await backend.getSetting('agents.permissionDefault')).toBe('fullAccess'),
  );
  expect(useAppStore.getState().agentPermissionDefault).toBe('fullAccess');
  expect(
    screen.getByRole('list', { name: 'AIs with their own permission' }),
  ).toHaveTextContent('Implementer');
  await user.click(screen.getByRole('button', { name: 'Let it follow too' }));
  await waitFor(async () =>
    expect((await backend.listAgentProfiles())[0]?.permissionLevel).toBe('appDefault'),
  );
  useAppStore.setState({ agentPermissionDefault: null });
});

it('shows what agents bring along only on request', async () => {
  const backend = setup({
    tools: [{ id: 'claude', displayName: 'Claude Code', installed: true }],
    agentPermissionDefault: 'cliSettings',
    agentAbilities: { browser: false },
    hostAbilities: {},
  });
  const detect = vi.spyOn(backend, 'detectAgentAbilities');
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 5: Safety' }));
  expect(screen.queryByRole('button', { name: 'See what they can use' })).toBeNull();
  await user.click(screen.getByRole('button', { name: /what your AI brings along/ }));
  expect(detect).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'See what they can use' }));
  expect(detect).toHaveBeenCalledWith('claude');
  expect(
    await screen.findByRole('list', { name: 'Apps of Claude Code' }),
  ).toBeInTheDocument();
});

it('turns desktop alerts on and shows the workspace folder', async () => {
  const backend = setup();
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 5: Safety' }));
  expect(screen.getByLabelText(/Folder for the files of workflows/)).toBeInTheDocument();
  const alerts = screen.getByRole('switch', {
    name: 'Also send system desktop notifications',
  });
  await waitFor(() => expect(alerts).toBeEnabled());
  await user.click(alerts);
  await waitFor(async () =>
    expect(await backend.getSetting('notifications.os')).toBe('1'),
  );
});

it('connects an app the person uses with its ready-made setup', async () => {
  const backend = setup();
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 2: Your work' }));
  const apps = screen.getByRole('group', { name: 'Apps you use' });
  await user.click(within(apps).getByRole('button', { name: /Notion/ }));
  await user.click(screen.getByRole('button', { name: 'Step 6: Apps' }));
  // GitHub stays out of the way for work that does not use it.
  expect(screen.queryByRole('heading', { name: 'GitHub' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Connect Notion' }));
  expect(screen.getByLabelText('Name')).toHaveValue('Notion');
  await user.click(screen.getByRole('button', { name: 'Save app' }));
  await waitFor(async () => expect(await backend.listMcpServers()).toHaveLength(1));
  expect(await screen.findByText('Connected')).toBeInTheDocument();
});

it('offers free tools for the kind of work, beyond the apps', async () => {
  setup();
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 2: Your work' }));
  const kinds = screen.getByRole('group', { name: 'Kinds of work' });
  await user.click(
    within(kinds).getByRole('button', { name: /Travel agent or tour leader/ }),
  );
  await user.click(screen.getByRole('button', { name: 'Step 6: Apps' }));
  const list = screen.getByRole('group', { name: 'Your apps' });
  expect(
    within(list).getByText('Kiwi.com flights (free, no account)'),
  ).toBeInTheDocument();
  expect(
    within(list).getByRole('button', { name: 'Connect Open-Meteo weather' }),
  ).toBeEnabled();
  await user.click(
    within(list).getByRole('button', { name: 'Connect Kiwi.com flights' }),
  );
  expect(screen.getByLabelText('Name')).toHaveValue('Kiwi.com flights');
});

it('adds any MCP server without leaving setup, and shows GitHub to developers', async () => {
  const backend = setup({ githubState: { installed: true, authenticated: false } });
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 6: Apps' }));
  expect(screen.getByText('Not signed in')).toBeInTheDocument();
  expect(screen.getByText('gh auth login')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Check again' })).toBeEnabled();
  const preset = MCP_PRESETS.find((p) => p.placeholder === undefined);
  if (preset === undefined) throw new Error('needs a setup without a placeholder');
  await user.click(screen.getByRole('button', { name: '+ Connect an app' }));
  await user.click(screen.getByRole('button', { name: `Set up ${preset.name}` }));
  expect(screen.getByLabelText('Name')).toHaveValue(preset.name);
  await user.click(screen.getByRole('button', { name: 'Save app' }));
  await waitFor(async () => expect(await backend.listMcpServers()).toHaveLength(1));
  expect(await screen.findByRole('button', { name: 'Check this app' })).toBeEnabled();
  expect(screen.getByText(/Saved '.*'\. Choose Check this app/)).toBeInTheDocument();
});

it('asks before setup goes on without the app that was chosen', async () => {
  const backend = setup();
  const onClose = vi.fn();
  render(
    <>
      <ConfirmHost />
      <OnboardingWizard onClose={onClose} />
    </>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 6: Apps' }));
  const preset = MCP_PRESETS.find((p) => p.placeholder === undefined);
  if (preset === undefined) throw new Error('needs a setup without a placeholder');
  await user.click(screen.getByRole('button', { name: '+ Connect an app' }));
  await user.click(screen.getByRole('button', { name: `Set up ${preset.name}` }));
  for (const name of ['Next', 'Back', 'Step 2: Your work', 'Skip setup']) {
    await user.click(screen.getByRole('button', { name }));
    expect(await screen.findByText('Go on without this app?')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Stay' }));
    expect(screen.getByLabelText('Name')).toHaveValue(preset.name);
  }
  expect(onClose).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Save app' }));
  await waitFor(async () => expect(await backend.listMcpServers()).toHaveLength(1));
  await screen.findByRole('button', { name: 'Check this app' });
  await user.click(screen.getByRole('button', { name: 'Next' }));
  expect(heading()).toHaveTextContent('You’re ready');
});

it('goes on at once while no app is chosen, or after a question', async () => {
  setup();
  render(
    <>
      <ConfirmHost />
      <OnboardingWizard onClose={() => {}} />
    </>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 6: Apps' }));
  await user.click(screen.getByRole('button', { name: '+ Connect an app' }));
  await user.click(screen.getByRole('button', { name: 'Next' }));
  expect(heading()).toHaveTextContent('You’re ready');
  await user.type(screen.getByLabelText('What you want done'), 'Sum up my sales');
  await user.click(screen.getByRole('button', { name: 'Back' }));
  const preset = MCP_PRESETS.find((p) => p.placeholder === undefined);
  await user.click(screen.getByRole('button', { name: '+ Connect an app' }));
  await user.click(screen.getByRole('button', { name: `Set up ${preset?.name ?? ''}` }));
  await user.click(screen.getByRole('button', { name: 'Next' }));
  await user.click(await screen.findByRole('button', { name: 'Go on without it' }));
  await waitFor(() => expect(heading()).toHaveTextContent('You’re ready'));
  // What was typed there before is still there.
  expect(screen.getByLabelText('What you want done')).toHaveValue('Sum up my sales');
});

it('never replaces saved answers that make no sense to it', async () => {
  const backend = setup();
  const read = backend.getSetting.bind(backend);
  vi.spyOn(backend, 'getSetting').mockImplementation((key) =>
    key === PERSONAL_SETTING ? Promise.resolve('{"roles": ["trav') : read(key),
  );
  const save = vi.spyOn(backend, 'setSetting');
  const onClose = vi.fn();
  render(<OnboardingWizard onClose={onClose} />);
  await userEvent.setup().click(screen.getByRole('button', { name: 'Skip setup' }));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(save).not.toHaveBeenCalledWith(PERSONAL_SETTING, expect.anything());
});

it('never replaces saved answers that could not be read', async () => {
  const backend = setup();
  const saved = JSON.stringify({ roles: ['travel'], tasks: [], apps: [], ideas: [] });
  await backend.setSetting(PERSONAL_SETTING, saved);
  const read = backend.getSetting.bind(backend);
  const failing = vi
    .spyOn(backend, 'getSetting')
    .mockImplementation((key) =>
      key === PERSONAL_SETTING ? Promise.reject(new Error('No answer')) : read(key),
    );
  const onClose = vi.fn();
  const view = render(<OnboardingWizard onClose={onClose} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Skip setup' }));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(await read(PERSONAL_SETTING)).toBe(saved);
  view.unmount();
  // What the person says now counts.
  render(<OnboardingWizard onClose={onClose} />);
  await user.click(screen.getByRole('button', { name: 'Step 2: Your work' }));
  await user.click(screen.getByRole('button', { name: /^Designer/ }));
  await user.click(screen.getByRole('button', { name: 'Skip setup' }));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
  failing.mockRestore();
  expect(parsePersonalProfile(await read(PERSONAL_SETTING))?.roles).toEqual(['designer']);
});

it('creates and opens the First Workflow from the last step', async () => {
  const backend = setup({ view: 'home' });
  const onClose = vi.fn();
  render(<OnboardingWizard onClose={onClose} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 7: Ready' }));
  // Drafting needs an AI first.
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

it('hands a goal or an idea to Workflows to draft', async () => {
  const backend = setup({
    profiles: [createDefaultProfile('claude')],
    view: 'home',
    pendingIntent: null,
  });
  await backend.setSetting(
    PERSONAL_SETTING,
    JSON.stringify({ roles: ['coach'], tasks: [], apps: [], ideas: ['Plan my week'] }),
  );
  const onClose = vi.fn();
  const view = render(<OnboardingWizard onClose={onClose} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 7: Ready' }));
  await user.click(await screen.findByRole('button', { name: 'Build: Plan my week' }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(useAppStore.getState().pendingIntent).toEqual({
    kind: 'generate',
    goal: 'Plan my week',
  });
  expect(parsePersonalProfile(await backend.getSetting(PERSONAL_SETTING))?.ideas).toEqual(
    ['Plan my week'],
  );
  view.unmount();
  render(<OnboardingWizard onClose={onClose} />);
  await user.click(screen.getByRole('button', { name: 'Step 7: Ready' }));
  await user.type(screen.getByLabelText('What you want done'), 'Summarize my notes');
  await user.click(screen.getByRole('button', { name: 'Draft a workflow' }));
  await waitFor(() =>
    expect(useAppStore.getState().pendingIntent).toEqual({
      kind: 'generate',
      goal: 'Summarize my notes',
    }),
  );
  expect(useAppStore.getState().view).toBe('workflows');
});

it('keeps answers picked while a scan runs, even after leaving the step', async () => {
  const backend = setup();
  let finish: (found: WorkSignals) => void = () => undefined;
  vi.spyOn(backend, 'scanWorkSignals').mockImplementation(
    () =>
      new Promise<WorkSignals>((resolve) => {
        finish = resolve;
      }),
  );
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 2: Your work' }));
  await user.click(screen.getByRole('button', { name: 'Suggest from my history' }));
  await user.click(screen.getByRole('button', { name: 'Step 3: Your AI' }));
  await user.click(screen.getByRole('button', { name: 'Step 2: Your work' }));
  expect(screen.getByRole('button', { name: 'Looking…' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: /^Developer/ }));
  await act(async () => {
    finish(demoWorkSignals({ aiHistory: true, shellHistory: false }));
    await Promise.resolve();
  });
  expect(screen.getByRole('button', { name: /^Developer/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(screen.getByRole('button', { name: /YouTuber or creator/ })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  expect(
    screen.getByRole('list', { name: 'What your history is mostly about' }),
  ).toBeInTheDocument();
});

it('never sets up twice when the person leaves and comes back mid-setup', async () => {
  const backend = setup({
    tools: [{ id: 'claude', displayName: 'Claude Code', installed: true }],
  });
  const list = backend.listWorkflows.bind(backend);
  const before = (await list()).length;
  let release: () => void = () => undefined;
  let held = false;
  vi.spyOn(backend, 'listWorkflows').mockImplementation(async () => {
    const existing = await list();
    if (!held) {
      held = true;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    }
    return existing;
  });
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 4: Your setup' }));
  const picked = within(screen.getByRole('region', { name: 'Ready-made workflows' }))
    .getAllByRole('checkbox')
    .filter((box) => (box as HTMLInputElement).checked).length;
  await user.click(screen.getByRole('button', { name: 'Set it up' }));
  await waitFor(() => expect(held).toBe(true));
  await user.click(screen.getByRole('button', { name: 'Step 5: Safety' }));
  await user.click(screen.getByRole('button', { name: 'Step 4: Your setup' }));
  expect(screen.getByRole('button', { name: 'Setting up…' })).toBeDisabled();
  await act(async () => {
    release();
    await Promise.resolve();
  });
  expect(await screen.findByRole('button', { name: 'Set up again' })).toBeEnabled();
  expect(await list()).toHaveLength(before + picked);
});

it('makes the helpers from the chosen Copilot CLI, not another CLI found here', async () => {
  const copilot = CUSTOM_CLI_PRESETS.find((p) => p.id === 'copilot');
  if (copilot === undefined) throw new Error('needs the Copilot preset');
  const backend = setup({
    tools: [
      { id: presetToolId(copilot), displayName: 'GitHub Copilot', installed: true },
      { id: 'opencode', displayName: 'OpenCode', installed: true },
    ],
  });
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 3: Your AI' }));
  expect(screen.getByRole('button', { name: /^GitHub Copilot/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await user.click(screen.getByRole('button', { name: 'Next' }));
  // Both tools are selected on Your AI. Limit this setup to Copilot.
  await user.selectOptions(
    screen.getByRole('combobox', { name: /Use for these helpers/ }),
    'copilot',
  );
  await user.click(screen.getByRole('button', { name: 'Set it up' }));
  expect(await screen.findByRole('button', { name: 'Set up again' })).toBeEnabled();
  const made = await backend.listAgentProfiles();
  expect(made.length).toBeGreaterThan(0);
  expect(made.every((p) => p.adapter === 'custom')).toBe(true);
});

it('gives code workflows the project folder chosen in setup', async () => {
  const backend = setup({
    tools: [{ id: 'claude', displayName: 'Claude Code', installed: true }],
  });
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 2: Your work' }));
  await user.click(screen.getByRole('button', { name: /^Developer/ }));
  await user.click(screen.getByRole('button', { name: 'Step 4: Your setup' }));
  await user.type(
    screen.getByLabelText('Project folder for the code workflows (optional)'),
    '/home/me/app',
  );
  await user.click(screen.getByRole('button', { name: 'Set it up' }));
  expect(await screen.findByRole('button', { name: 'Set up again' })).toBeEnabled();
  const review = (await backend.listWorkflows()).find(
    (w) => w.name === 'Review Pull Request',
  );
  if (review === undefined) throw new Error('needs Review Pull Request');
  expect(review.definition.defaults?.repoDir).toBe('/home/me/app');
  const issues = await backend.validateWorkflow(review.definition);
  expect(issues.filter((issue) => issue.code === 'git-dir-required')).toEqual([]);
});

it('moves focus to the new step title when its button goes away', async () => {
  setup();
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 4: Your setup' }));
  await user.click(screen.getByRole('button', { name: 'Change' }));
  expect(document.activeElement).toBe(heading());
  expect(heading()).not.toHaveTextContent(/setup/i);
});

it('offers matching jobs on both installed tools and skips an undetected tool', async () => {
  const cursor = CUSTOM_CLI_PRESETS.find((p) => p.id === 'cursor');
  if (cursor === undefined) throw new Error('needs the Cursor preset');
  const backend = setup({
    tools: [
      { id: presetToolId(cursor), displayName: 'Cursor CLI', installed: true },
      { id: 'opencode', displayName: 'OpenCode', installed: true },
    ],
  });
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 3: Your AI' }));
  // Copilot is paid for too, but not installed here.
  await user.click(screen.getByRole('button', { name: /^GitHub Copilot/ }));
  await user.click(screen.getByRole('button', { name: 'Next' }));
  await user.click(screen.getByRole('button', { name: 'Set it up' }));
  expect(await screen.findByRole('button', { name: 'Set up again' })).toBeEnabled();
  const made = await backend.listAgentProfiles();
  expect(made.length).toBeGreaterThan(0);
  const cursorProfiles = made.filter((p) => p.executable === cursor.executable);
  expect(cursorProfiles.length).toBeGreaterThan(0);
  expect(cursorProfiles.every((p) => p.name.startsWith(cursor.name))).toBe(true);
  expect(
    made
      .filter((p) => p.adapter === 'opencode')
      .map((p) => p.role)
      .sort(),
  ).toEqual(cursorProfiles.map((p) => p.role).sort());
  expect(made).toHaveLength(cursorProfiles.length * 2);
});

it('keeps template ticks made while a scan runs', async () => {
  const backend = setup({
    tools: [{ id: 'claude', displayName: 'Claude Code', installed: true }],
  });
  let finish: (found: WorkSignals) => void = () => undefined;
  vi.spyOn(backend, 'scanWorkSignals').mockImplementation(
    () =>
      new Promise<WorkSignals>((resolve) => {
        finish = resolve;
      }),
  );
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 2: Your work' }));
  await user.click(screen.getByRole('button', { name: /YouTuber or creator/ }));
  await user.click(screen.getByRole('button', { name: 'Suggest from my history' }));
  await user.click(screen.getByRole('button', { name: 'Step 4: Your setup' }));
  const ready = (): HTMLElement =>
    screen.getByRole('region', { name: 'Ready-made workflows' });
  const first = within(ready()).getAllByRole('checkbox')[0];
  if (first === undefined) throw new Error('needs a template');
  const name = first.parentElement?.textContent ?? '';
  expect(first).toBeChecked();
  await user.click(first);
  await act(async () => {
    finish(demoWorkSignals({ aiHistory: true, shellHistory: false }));
    await Promise.resolve();
  });
  const again = within(ready())
    .getAllByRole('checkbox')
    .find((box) => box.parentElement?.textContent === name);
  expect(again).not.toBeChecked();
});

it('keeps the project folder across steps and adds it when set up again', async () => {
  const backend = setup({
    tools: [{ id: 'claude', displayName: 'Claude Code', installed: true }],
  });
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 2: Your work' }));
  await user.click(screen.getByRole('button', { name: /^Developer/ }));
  await user.click(screen.getByRole('button', { name: 'Step 4: Your setup' }));
  await user.click(screen.getByRole('button', { name: 'Set it up' }));
  expect(await screen.findByRole('button', { name: 'Set up again' })).toBeEnabled();
  const folder = 'Project folder for the code workflows (optional)';
  await user.type(screen.getByLabelText(folder), '/home/me/app');
  await user.click(screen.getByRole('button', { name: 'Step 5: Safety' }));
  await user.click(screen.getByRole('button', { name: 'Step 4: Your setup' }));
  expect(screen.getByLabelText(folder)).toHaveValue('/home/me/app');
  await user.click(screen.getByRole('button', { name: 'Set up again' }));
  expect(
    await screen.findByText(/Added the project folder to \d+ code workflow/),
  ).toBeInTheDocument();
  const review = (await backend.listWorkflows()).find(
    (w) => w.name === 'Review Pull Request',
  );
  expect(review?.definition.defaults?.repoDir).toBe('/home/me/app');
});

/** Untick every ready-made workflow and idea on Your setup. */
async function untickEverything(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  for (const name of ['Ready-made workflows', 'Made for you by your AI']) {
    const region = screen.queryByRole('region', { name });
    if (region === null) continue;
    for (const box of within(region).getAllByRole('checkbox'))
      if ((box as HTMLInputElement).checked) await user.click(box);
  }
}

it('recommends creating the AI helpers when no workflow is picked', async () => {
  const backend = setup({
    tools: [{ id: 'claude', displayName: 'Claude Code', installed: true }],
  });
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 2: Your work' }));
  await user.click(screen.getByRole('button', { name: /YouTuber or creator/ }));
  await user.click(screen.getByRole('button', { name: 'Step 4: Your setup' }));
  await untickEverything(user);
  expect(screen.getByRole('note')).toHaveTextContent(
    'Recommended: create your AI helpers now.',
  );
  const workflows = (await backend.listWorkflows()).length;
  await user.click(screen.getByRole('button', { name: 'Create my AI helpers' }));
  await waitFor(async () =>
    expect((await backend.listAgentProfiles()).length).toBeGreaterThan(0),
  );
  expect(await backend.listWorkflows()).toHaveLength(workflows);
  expect(screen.queryByRole('note')).toBeNull();
});

it('offers to create the AI helpers when Next leaves Your setup with nothing set up', async () => {
  const backend = setup({
    tools: [{ id: 'claude', displayName: 'Claude Code', installed: true }],
  });
  render(
    <>
      <OnboardingWizard onClose={() => {}} />
      <ConfirmHost />
    </>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 4: Your setup' }));
  await untickEverything(user);
  await user.click(screen.getByRole('button', { name: 'Next' }));
  const ask = await screen.findByRole('alertdialog', {
    name: 'Create your AI helpers first?',
  });
  await user.click(within(ask).getByRole('button', { name: 'Create my AI helpers' }));
  await waitFor(() =>
    expect(heading()).toHaveTextContent('How much may your AI do on its own?'),
  );
  expect((await backend.listAgentProfiles()).length).toBeGreaterThan(0);
});

it('moves on without helpers when the person skips the offer', async () => {
  const backend = setup({
    tools: [{ id: 'claude', displayName: 'Claude Code', installed: true }],
  });
  render(
    <>
      <OnboardingWizard onClose={() => {}} />
      <ConfirmHost />
    </>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 4: Your setup' }));
  await untickEverything(user);
  await user.click(screen.getByRole('button', { name: 'Next' }));
  const ask = await screen.findByRole('alertdialog');
  await user.click(within(ask).getByRole('button', { name: 'Skip for now' }));
  await waitFor(() =>
    expect(heading()).toHaveTextContent('How much may your AI do on its own?'),
  );
  expect(await backend.listAgentProfiles()).toHaveLength(0);
});

it('asks the same question when a later step dot leaves Your setup', async () => {
  setup({ tools: [{ id: 'claude', displayName: 'Claude Code', installed: true }] });
  render(
    <>
      <OnboardingWizard onClose={() => {}} />
      <ConfirmHost />
    </>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 4: Your setup' }));
  await untickEverything(user);
  await user.click(screen.getByRole('button', { name: 'Step 6: Apps' }));
  const ask = await screen.findByRole('alertdialog', {
    name: 'Create your AI helpers first?',
  });
  await user.click(within(ask).getByRole('button', { name: 'Create my AI helpers' }));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Step 6: Apps' })).toHaveAttribute(
      'aria-current',
      'step',
    ),
  );
  // The "Added …" note follows onto the next step instead of vanishing.
  expect(screen.getByText(/^Added /)).toBeInTheDocument();
});

it('marks this version as seen on first setup but not when setup runs again', async () => {
  const backend = setup();
  const first = vi.fn();
  const { unmount } = render(<OnboardingWizard onClose={first} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Skip setup' }));
  await waitFor(() => expect(first).toHaveBeenCalled());
  expect(await backend.getSetting(WHATS_NEW_SETTING)).toBe(WHATS_NEW.version);
  unmount();

  // Someone who already finished setup keeps their own What's new state.
  await backend.setSetting(WHATS_NEW_SETTING, '0.6.0');
  const again = vi.fn();
  render(<OnboardingWizard onClose={again} />);
  await user.click(screen.getByRole('button', { name: 'Skip setup' }));
  await waitFor(() => expect(again).toHaveBeenCalled());
  expect(await backend.getSetting(WHATS_NEW_SETTING)).toBe('0.6.0');
});

it('can start locally and never invents a provider if no AI was selected', async () => {
  const backend = setup();
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Try a sample without AI' }));
  expect(screen.getByRole('button', { name: 'Create and open it' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Draft a workflow' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Step 4: Your setup' }));
  expect(screen.getByText(/No new AI helpers/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Set it up' }));
  await screen.findByRole('button', { name: 'Set up again' });
  expect(await backend.listAgentProfiles()).toEqual([]);
});
it('finds another CLI, rechecks just tools and uses the chosen one even with a built-in installed', async () => {
  const backend = setup({
    tools: [{ id: 'claude', displayName: 'Claude Code', installed: true }],
  });
  const refresh = vi.spyOn(backend, 'detectTools').mockResolvedValue([
    { id: 'cli-ollama', displayName: 'Ollama', installed: true },
    { id: 'claude', displayName: 'Claude Code', installed: true },
  ]);
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 3: Your AI' }));
  const search = screen.getByRole('searchbox', { name: 'Find an AI tool' });
  await user.type(search, 'ollama');
  await user.click(screen.getByRole('button', { name: /^Ollama/ }));
  expect(screen.getByText(/ollama.com\/install/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Check again' }));
  expect(await screen.findByText(/Found 2 of 2/)).toBeVisible();
  expect(refresh).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole('button', { name: 'Next' }));
  await user.selectOptions(
    screen.getByRole('combobox', { name: /Use for these helpers/ }),
    'preset-ollama',
  );
  expect(screen.getByText('Notes to a Follow-up Email')).toBeVisible();
  expect(screen.queryByText('Meeting Notes to Actions')).toBeNull();
  await user.click(screen.getByText('What will each helper do?'));
  await user.click(screen.getByRole('button', { name: 'Set it up' }));
  await screen.findByRole('button', { name: 'Set up again' });
  const made = await backend.listAgentProfiles();
  expect(made.length).toBeGreaterThan(0);
  expect(made.every((p) => p.executable === 'ollama')).toBe(true);
  expect(made.map((p) => p.role)).toEqual(
    expect.arrayContaining([
      'planning',
      'writer',
      'researcher',
      'deepReview',
      'workflowGenerator',
    ]),
  );
  const followUp = (await backend.listWorkflows()).find(
    (w) => w.name === 'Notes to a Follow-up Email',
  );
  expect(
    followUp?.definition.nodes.find((n) => n.type === 'agent')?.config.agentProfileId,
  ).toBe(made.find((p) => p.role === 'writer')?.id);
  await user.click(screen.getByRole('button', { name: 'Set up again' }));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Set up again' })).toBeEnabled(),
  );
  expect(await backend.listAgentProfiles()).toHaveLength(made.length);
  await user.click(screen.getByRole('button', { name: 'Step 7: Ready' }));
  await user.click(screen.getByRole('button', { name: /Try meeting notes/ }));
  await user.click(screen.getByRole('button', { name: 'Draft a workflow' }));
  await waitFor(() =>
    expect(useAppStore.getState().pendingIntent).toMatchObject({
      kind: 'generate',
      profileId: made.find((p) => p.role === 'workflowGenerator')?.id,
    }),
  );
  useAppStore.setState({ pendingIntent: null });
});

it.each(['untouched', 'toggled', 'deselected'])(
  'uses the saved Writer only on a selected tool (%s)',
  async (choice) => {
    const backend = setup({
      tools: [
        { id: 'claude', displayName: 'Claude Code', installed: true },
        { id: 'opencode', displayName: 'OpenCode', installed: true },
      ],
    });
    const saved = await backend.saveAgentProfile({
      ...createDefaultProfile('opencode'),
      role: 'writer',
      name: 'My writer',
    });
    useAppStore.setState({ profiles: [saved] });
    await backend.savePreference({
      key: 'role.writer.profile',
      scope: '*',
      enabled: true,
      source: 'manual',
      value: saved.id,
      note: '',
    });
    render(<OnboardingWizard onClose={() => {}} />);
    const user = userEvent.setup();
    if (choice !== 'untouched') {
      await user.click(screen.getByRole('button', { name: 'Step 3: Your AI' }));
      const tool = screen.getByRole('button', { name: /^OpenCode/ });
      await user.click(tool);
      if (choice === 'toggled')
        await user.click(screen.getByRole('button', { name: /^OpenCode/ }));
    }
    await user.click(screen.getByRole('button', { name: 'Step 4: Your setup' }));
    await user.click(screen.getByRole('button', { name: 'Set it up' }));
    await screen.findByRole('button', { name: 'Set up again' });
    const savedFlow = (await backend.listWorkflows()).find(
      (w) => w.name === 'Notes to a Follow-up Email',
    );
    const writer = savedFlow?.definition.nodes.find((n) => n.type === 'agent')?.config
      .agentProfileId;
    if (choice === 'deselected') {
      expect(
        (await backend.listAgentProfiles()).find((p) => p.id === writer)?.adapter,
      ).toBe('claude');
    } else {
      expect(writer).toBe(saved.id);
    }
  },
);
it('lets someone with another profile draft when their preferred tool needs installing', async () => {
  const backend = setup({
    tools: [
      { id: 'cli-ollama', displayName: 'Ollama', installed: false },
      { id: 'codex', displayName: 'Codex', installed: true },
    ],
  });
  const saved = await backend.saveAgentProfile({
    ...createDefaultProfile('codex'),
    name: 'Already here',
  });
  useAppStore.setState({ profiles: [saved] });
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 3: Your AI' }));
  await user.type(screen.getByRole('searchbox', { name: 'Find an AI tool' }), 'Ollama');
  await user.click(screen.getByRole('button', { name: /^Ollama/ }));
  await user.click(screen.getByRole('button', { name: 'Next' }));
  await user.selectOptions(
    screen.getByRole('combobox', { name: /Use for these helpers/ }),
    'preset-ollama',
  );
  await user.click(screen.getByRole('button', { name: 'Set it up' }));
  await screen.findByRole('button', { name: 'Set up again' });
  await user.click(screen.getByRole('button', { name: 'Step 7: Ready' }));
  expect(screen.getByText(/Choose another helper/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: /Try meeting notes/ }));
  await user.click(screen.getByRole('button', { name: 'Draft a workflow' }));
  await waitFor(() =>
    expect(useAppStore.getState().pendingIntent?.kind).toBe('generate'),
  );
  expect(useAppStore.getState().pendingIntent).not.toHaveProperty('profileId');
  useAppStore.setState({ pendingIntent: null });
});

it('reuses a pinned Ollama Writer with its configured model when the preset is selected', async () => {
  const backend = setup({
    tools: [
      { id: 'claude', displayName: 'Claude Code', installed: true },
      { id: 'cli-ollama', displayName: 'Ollama', installed: true },
    ],
  });
  const saved = await backend.saveAgentProfile({
    ...createDefaultProfile('custom'),
    name: 'Local writer',
    role: 'writer',
    executable: '/usr/local/bin/ollama',
    extraArgs: ['run', 'my-model'],
  });
  useAppStore.setState({ profiles: [saved] });
  render(<OnboardingWizard onClose={() => {}} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Step 4: Your setup' }));
  await user.selectOptions(
    screen.getByRole('combobox', { name: /Use for these helpers/ }),
    'preset-ollama',
  );
  expect(screen.getByRole('region', { name: 'AI helpers' })).toHaveTextContent(
    'Local writer (Ollama (local models) · my-model)',
  );
  await user.click(screen.getByRole('button', { name: 'Set it up' }));
  await screen.findByRole('button', { name: 'Set up again' });
  expect((await backend.listAgentProfiles()).filter((p) => p.role === 'writer')).toEqual([
    saved,
  ]);
  const workflow = (await backend.listWorkflows()).find(
    (w) => w.name === 'Notes to a Follow-up Email',
  );
  expect(
    workflow?.definition.nodes.find((n) => n.type === 'agent')?.config.agentProfileId,
  ).toBe(saved.id);
});

it('connects an AI that runs on this computer without installing a program', async () => {
  const backend = setup();
  vi.spyOn(backend, 'findLocalAi').mockResolvedValue([
    { service: 'ollama', name: 'Ollama', models: [{ id: 'tiny', name: 'Tiny' }] },
  ]);
  const user = userEvent.setup();
  render(<OnboardingWizard onClose={() => {}} />);
  await user.click(await screen.findByRole('button', { name: 'Step 3: Your AI' }));
  await user.click(
    await screen.findByRole('button', { name: 'Use Ollama on this computer, free' }),
  );
  const dialog = screen.getByRole('dialog', { name: 'Connect an AI' });
  expect(within(dialog).getByLabelText('Model')).toHaveValue('tiny');
  await user.click(within(dialog).getByRole('button', { name: 'Save' }));
  expect(await screen.findByText('Ollama — General purpose')).toBeVisible();
  const made = (await backend.listAgentProfiles()).find((p) => p.adapter === 'direct');
  expect(made?.model).toBe('tiny');
  expect(made?.connection).toEqual({ service: 'ollama', files: 'write', web: false });
});
