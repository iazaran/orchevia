import { codexTool, claudeTool } from '../test/cli-models';
import { describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { __setMockBackendForTests } from '../lib/backend';
import { useAppStore } from '../store';
import { useSetupCheckStore } from '../lib/setup-checks';
import { AgentsView } from './AgentsView';
import { ConfirmHost } from './ConfirmDialog';
import { createDefaultProfile, WELL_KNOWN_ROLES, roleLabel } from '../lib/agents';
import { createEmptyWorkflow, type ToolStatus } from '../lib/workflow';

/** Claude Code and Codex found on this computer. */
const FOUND_CLIS: ToolStatus[] = [
  claudeTool,
  codexTool,
  { id: 'gemini', displayName: 'Gemini CLI', installed: false },
];

describe('provider browser', () => {
  it('rechecks effort options when switching CLI, model and executable', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    const probe = vi.spyOn(backend, 'inspectAgentExecutable').mockResolvedValue({
      ...codexTool,
      path: '/opt/test/codex',
      version: '0.166.0',
      catalog: { signedIn: true, models: codexTool.catalog?.models.slice(1) ?? [] },
    });
    useAppStore.setState({
      tools: FOUND_CLIS,
      profiles: [],
      knownFolders: [],
      adapters: [],
    });
    const user = userEvent.setup();
    render(<AgentsView />);
    await user.click(screen.getByRole('button', { name: '+ New profile' }));
    const effort = screen.getByLabelText(/Effort \/ reasoning/);
    const options = (): string[] =>
      within(effort)
        .getAllByRole('option')
        .map((o) => o.textContent);
    expect(options()).toEqual([
      'CLI default · model default High',
      'Low',
      'Medium',
      'High',
      'Max',
    ]);
    await user.selectOptions(effort, 'high');
    expect(screen.getByText('--effort high')).toBeVisible();
    await user.selectOptions(screen.getByLabelText('Provider / CLI'), 'codex');
    expect(effort).toHaveValue('');
    expect(screen.queryByText('--effort high')).toBeNull();
    expect(options()).toEqual([
      'CLI default · model default Medium',
      'Low',
      'Medium',
      'High',
      'Extra High (xhigh)',
      'Max',
      'Ultra',
      'Persistent',
    ]);
    await user.selectOptions(effort, 'xhigh');
    expect(effort).toHaveValue('xhigh');
    expect(screen.getByText('-c model_reasoning_effort="xhigh"')).toBeVisible();
    await user.selectOptions(effort, 'high');
    expect(effort).toHaveAccessibleDescription(
      '-c model_reasoning_effort="high" · Depth for complex tasks',
    );
    await user.click(screen.getByRole('button', { name: 'gpt-6.2-sol' }));
    expect(options()).toEqual(['CLI default', 'High · review selection', 'Low']);
    expect(screen.queryByText('-c model_reasoning_effort="high"')).toBeNull();
    await user.type(screen.getByLabelText(/^Executable/), '/opt/test/codex');
    expect(probe).not.toHaveBeenCalled();
    await user.click(
      screen.getByRole('button', { name: 'Check models with this executable' }),
    );
    expect(await screen.findByText(/0.166.0/)).toBeVisible();
    expect(options()).toEqual(['CLI default', 'High · review selection', 'Low']);
    expect(screen.queryByRole('button', { name: 'gpt-6.3-astra' })).toBeNull();
  });

  it('focuses one provider, filters its profiles and keeps the selection across discovery', async () => {
    localStorage.clear();
    __setMockBackendForTests();
    useAppStore.setState({
      tools: FOUND_CLIS,
      profiles: [
        { ...createDefaultProfile('claude'), name: 'Author' },
        { ...createDefaultProfile('codex'), name: 'Morning review' },
        {
          ...createDefaultProfile('codex'),
          name: 'Night review',
          model: 'special-model',
        },
      ],
    });
    const user = userEvent.setup();
    render(<AgentsView />);
    const providers = screen.getByRole('navigation', { name: 'AI providers' });
    expect(screen.getByRole('article', { name: 'Claude Code' })).toBeInTheDocument();
    expect(screen.queryByText('Morning review')).toBeNull();
    await user.click(within(providers).getByRole('button', { name: /Codex/ }));
    const search = screen.getByRole('searchbox', { name: 'Search AI agents' });
    await user.type(search, 'night special');
    expect(screen.getByText('Night review')).toBeVisible();
    expect(screen.queryByText('Morning review')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Find a CLI to install' }));
    const discover = screen.getByRole('searchbox', { name: 'Search available CLIs' });
    expect(discover).toHaveFocus();
    await user.type(discover, 'gemini');
    expect(screen.getByRole('article', { name: 'Gemini CLI' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Back to my agents' }));
    expect(search).toHaveValue('night special');
    expect(screen.getByRole('article', { name: 'Codex' })).toBeVisible();
    await user.clear(search);
    expect(screen.getByText('Morning review')).toBeVisible();
    await user.click(
      within(screen.getByRole('region', { name: 'Night review' })).getByText(
        'Profile details',
      ),
    );
    expect(screen.getByText('special-model')).toBeVisible();
  });

  it('prioritizes a missing CLI needed by a workflow and focuses repairs by keyboard', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    const missing = createDefaultProfile('gemini');
    const workflow = createEmptyWorkflow('Nightly research');
    workflow.nodes.push({
      id: 'research',
      type: 'agent',
      position: { x: 0, y: 0 },
      config: { agentProfileId: missing.id },
    });
    useAppStore.setState({
      tools: FOUND_CLIS,
      profiles: [createDefaultProfile('claude'), missing],
      workflows: [await backend.saveWorkflow(workflow)],
    });
    const user = userEvent.setup();
    const view = render(<AgentsView />);
    const providers = screen.getByRole('navigation', { name: 'AI providers' });
    const first = within(providers).getAllByRole('button')[0]!;
    expect(first).toHaveTextContent('Gemini CLI');
    expect(first).toHaveTextContent('Needed by workflows');
    expect(first).toHaveAttribute('aria-current', 'true');
    const second = within(providers).getAllByRole('button')[1]!;
    second.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('article', { name: 'Claude Code' })).toBeVisible();
    await user.tab({ shift: true });
    await user.keyboard('{Enter}');
    const repair = screen.getByText('Repair installation');
    for (const _provider of within(providers).getAllByRole('button')) await user.tab();
    expect(repair).toHaveFocus();
    await user.click(repair);
    expect(screen.getByText('npm install -g @google/gemini-cli')).toBeVisible();
    expect(screen.getByText('1 workflow')).toBeVisible();
    view.unmount();
    useAppStore.setState({ workflows: [] });
  });

  it('allows Fast only for the verified CLI and model and explains its cost', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    useAppStore.setState({ tools: FOUND_CLIS, profiles: [] });
    const user = userEvent.setup();
    render(<AgentsView />);
    await user.click(screen.getByRole('button', { name: '+ New profile' }));
    await user.type(
      screen.getByLabelText('Best for (optional)'),
      'Short monthly reports',
    );
    const speed = screen.getByLabelText('Speed');
    expect(speed).toHaveValue('normal');
    const fast = within(speed).getByRole('option', { name: 'Fast' });
    expect(fast).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'opus' }));
    const check = screen.getByRole('button', { name: 'Check Fast availability' });
    await user.click(check);
    expect(fast).toBeDisabled();
    expect(await screen.findByText(/desktop app to verify Fast/)).toBeVisible();
    vi.spyOn(backend, 'verifyAgentSpeed').mockResolvedValue();
    await user.click(check);
    await waitFor(() => expect(fast).toBeEnabled());
    await user.selectOptions(speed, 'fast');
    expect(screen.getByText(/uses more.*credits/i)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'opus' }));
    expect(speed).toHaveValue('fast');
    await user.click(screen.getByRole('button', { name: 'sonnet' }));
    expect(fast).toBeDisabled();
    expect(speed).toHaveValue('normal');
    await user.click(screen.getByRole('button', { name: 'opus' }));
    await user.click(check);
    await user.selectOptions(speed, 'fast');
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(async () =>
      expect((await backend.listAgentProfiles())[0]).toMatchObject({
        speed: 'fast',
        bestFor: 'Short monthly reports',
        model: 'opus',
      }),
    );
    const [profile] = await backend.listAgentProfiles();
    const preview = await backend.previewAgentCommand(profile!.id, 'hi');
    expect(preview.args).toContain('{"fastMode":true}');
    expect(preview.preview).toContain(`--settings '{"fastMode":true}'`);
  });

  it('revokes a stale Fast choice if account verification fails at save', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    vi.spyOn(backend, 'verifyAgentSpeed').mockResolvedValueOnce();
    useAppStore.setState({ tools: FOUND_CLIS, profiles: [] });
    const user = userEvent.setup();
    render(<AgentsView />);
    await user.click(screen.getByRole('button', { name: '+ New profile' }));
    await user.click(screen.getByRole('button', { name: 'opus' }));
    await user.click(screen.getByRole('button', { name: 'Check Fast availability' }));
    const speed = screen.getByLabelText('Speed');
    await user.selectOptions(speed, 'fast');
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    const editor = screen.getByRole('dialog', { name: 'New agent profile' });
    expect(await within(editor).findByRole('alert')).toHaveTextContent(
      /check fast availability/i,
    );
    expect(within(speed).getByRole('option', { name: 'Fast' })).toBeDisabled();
    expect(await backend.listAgentProfiles()).toEqual([]);
    await user.selectOptions(speed, 'normal');
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    expect((await backend.listAgentProfiles())[0]?.speed).toBe('normal');
  });

  it('keeps old overrides intact and asks to resolve a conflicting explicit speed', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    const legacy = await backend.saveAgentProfile({
      ...createDefaultProfile('codex'),
      speed: undefined,
      extraArgs: ['-c', 'service_tier="fast"'],
    });
    useAppStore.setState({ tools: FOUND_CLIS, profiles: [legacy] });
    const user = userEvent.setup();
    render(<AgentsView />);
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const speed = screen.getByLabelText('Speed');
    expect(speed).toHaveValue('');
    await user.selectOptions(speed, 'normal');
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('conflicts with Speed');
    await user.selectOptions(speed, '');
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    const preview = await backend.previewAgentCommand(legacy.id, 'hi');
    expect(preview.args).toEqual(['exec', '--json', '-c', 'service_tier="fast"', '-']);
    expect(preview.preview).toContain(`-c 'service_tier="fast"'`);
  });
});

describe('agent profile skills', () => {
  it('keeps usage reporting in Usage & costs rather than duplicating it in Agents', async () => {
    __setMockBackendForTests();
    useAppStore.setState({
      profiles: [{ ...createDefaultProfile('claude'), name: 'Configured profile' }],
      adapters: [],
      tools: FOUND_CLIS,
      knownFolders: [],
    });
    await act(async () => {
      render(<AgentsView />);
      await Promise.resolve();
    });
    expect(screen.getByText('Configured profile')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Agent usage' })).not.toBeInTheDocument();
  });

  it('saves a manually selected skill from the profile editor', async () => {
    const backend = __setMockBackendForTests();
    useAppStore.setState({
      profiles: [],
      adapters: [],
      tools: FOUND_CLIS,
      knownFolders: [],
    });
    const user = userEvent.setup();
    render(<AgentsView />);

    await user.click(screen.getByRole('button', { name: '+ New profile' }));
    await user.type(screen.getByLabelText('Skills (optional)'), 'code-review');
    await user.click(screen.getByRole('button', { name: 'Add skill' }));
    expect(screen.getByRole('button', { name: 'code-review · Remove' })).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Save profile' }));

    await waitFor(async () => {
      const profiles = await backend.listAgentProfiles();
      expect(profiles[0]?.skills).toEqual(['code-review']);
    });
  });
});

describe('agent profile permissions', () => {
  it('saves allowed tools and confirms before granting full access', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    useAppStore.setState({
      profiles: [],
      adapters: [],
      tools: FOUND_CLIS,
      knownFolders: [],
    });
    const user = userEvent.setup();
    render(
      <>
        <AgentsView />
        <ConfirmHost />
      </>,
    );

    await user.click(screen.getByRole('button', { name: '+ New profile' }));
    const level = screen.getByLabelText('Permissions');
    // New profiles follow the app default, which is the Claude Code settings
    // until the user chooses: no flag, nothing widened.
    expect(level).toHaveValue('appDefault');
    expect(
      screen.getByText(/Follows Settings → AI agents → Agent permissions/),
    ).toHaveTextContent('now CLI settings, not chosen yet');
    await user.selectOptions(level, 'allowedTools');
    // Nothing complains before the first Save; that Save names the missing list.
    expect(screen.queryByRole('alert')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Allowed tools needs at least one tool.',
    );
    expect(await backend.listAgentProfiles()).toEqual([]);
    await user.type(
      screen.getByLabelText('Allowed tools (one per line)'),
      'mcp__jira{Enter}Bash(git status *)',
    );
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(async () => {
      const [saved] = await backend.listAgentProfiles();
      expect(saved?.permissionLevel).toBe('allowedTools');
      expect(saved?.allowedTools).toEqual(['mcp__jira', 'Bash(git status *)']);
    });
    expect(await screen.findByText('Allowed tools (2)')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Edit' }));
    await user.selectOptions(screen.getByLabelText('Permissions'), 'fullAccess');
    expect(screen.getByText(/skips every permission check/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    // Cancelling the confirmation keeps the narrower setting.
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent("Give 'Claude Code — Maker' full access?");
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect((await backend.listAgentProfiles())[0]?.permissionLevel).toBe('allowedTools');
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    await user.click(await screen.findByRole('button', { name: 'Allow full access' }));
    await waitFor(async () => {
      expect((await backend.listAgentProfiles())[0]?.permissionLevel).toBe('fullAccess');
    });
  });

  it('keeps the profile controls outside the scrolling fields and offers Codex Astra', async () => {
    localStorage.clear();
    __setMockBackendForTests();
    const profile = { ...createDefaultProfile('codex'), model: 'gpt-6.2-sol' };
    useAppStore.setState({
      profiles: [profile],
      tools: FOUND_CLIS,
      knownFolders: [],
      adapters: [],
    });
    const user = userEvent.setup();
    render(<AgentsView />);
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const editor = within(screen.getByRole('dialog', { name: 'Edit agent profile' }));
    const model = editor.getByLabelText(/Model \(adapter/);
    expect(model).toHaveValue('gpt-6.2-sol');
    await user.click(editor.getByRole('button', { name: 'gpt-6.3-astra' }));
    expect(model).toHaveValue('gpt-6.3-astra');
    const fields = model.closest('.modal-body');
    expect(fields).not.toBeNull();
    expect(fields).not.toContainElement(
      editor.getByRole('heading', { name: 'Edit profile' }),
    );
    expect(fields).not.toContainElement(
      editor.getByRole('button', { name: 'Close profile editor' }),
    );
    const save = editor.getByRole('button', { name: 'Save profile' });
    expect(fields).not.toContainElement(save);
    await user.clear(editor.getByLabelText('Name'));
    await user.click(save);
    expect(fields).not.toContainElement(editor.getByRole('alert'));
  });

  it('offers Codex only the levels its CLI can express', async () => {
    __setMockBackendForTests();
    useAppStore.setState({
      profiles: [],
      adapters: [],
      tools: FOUND_CLIS,
      knownFolders: [],
    });
    const user = userEvent.setup();
    render(<AgentsView />);
    await user.selectOptions(screen.getByLabelText('AI CLI for new profile'), 'codex');
    await user.click(screen.getByRole('button', { name: '+ New profile' }));
    const options = Array.from(
      screen.getByLabelText<HTMLSelectElement>('Permissions').options,
    ).map((option) => option.textContent);
    expect(options).toEqual([
      'App default (CLI settings, not chosen yet)',
      'Use Codex settings',
      'Full access',
    ]);
  });

  it('shows what a profile at the app default runs with', async () => {
    __setMockBackendForTests();
    const profile = { ...createDefaultProfile('claude'), name: 'Follows default' };
    useAppStore.setState({
      profiles: [profile],
      agentPermissionDefault: 'fullAccess',
      adapters: [],
      tools: FOUND_CLIS,
      knownFolders: [],
    });
    const user = userEvent.setup();
    render(<AgentsView />);
    const fact = screen.getByText('App default · Full access');
    expect(fact).toHaveClass('profile-fact-risk');
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(
      within(screen.getByLabelText('Permissions')).getByRole('option', {
        name: 'App default (Full access)',
      }),
    ).toBeInTheDocument();
    useAppStore.setState({ agentPermissionDefault: null });
  });
});

describe('agent setup check', () => {
  it('runs one profile check on request and shows each item with its hint', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    const profile = await backend.saveAgentProfile({
      ...createDefaultProfile('claude'),
      name: 'Implementer',
    });
    let calls = 0;
    backend.checkAgentSetup = (id) => {
      calls += 1;
      return Promise.resolve({
        profileId: id,
        profileName: 'Implementer',
        status: 'warning',
        durationMs: 4200,
        items: [
          {
            id: 'installed',
            label: 'CLI installed',
            status: 'passed',
            detail: '/bin/claude',
          },
          {
            id: 'answered',
            label: 'Signed in and answering',
            status: 'passed',
            detail: 'Answered in 4s.',
          },
          {
            id: 'readFile',
            label: 'Reads files in its working folder',
            status: 'passed',
            detail: 'Read it.',
          },
          {
            id: 'editFile',
            label: 'Edits files without asking',
            status: 'warning',
            detail:
              'Under your Claude Code settings, steps that edit files will be refused.',
            hint: 'Give this profile `Full access` in Agents.',
          },
        ],
      });
    };
    useAppStore.setState({
      profiles: [profile],
      adapters: [],
      tools: FOUND_CLIS,
      knownFolders: [],
    });
    const user = userEvent.setup();
    render(<AgentsView />);

    expect(calls).toBe(0);
    await user.click(screen.getByRole('button', { name: 'Check setup' }));
    const list = await screen.findByRole('list', { name: 'Setup check for Implementer' });
    expect(calls).toBe(1);
    expect(screen.getByText('Works, with limits')).toBeInTheDocument();
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(4);
    expect(items[3]).toHaveTextContent('Limited');
    expect(within(items[3]!).getByText('Full access').tagName).toBe('CODE');
  });
});

describe('remembered setup check', () => {
  it('shows the last check after a restart and marks it when something changed', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    const profile = await backend.saveAgentProfile({
      ...createDefaultProfile('claude'),
      name: 'Remembered',
    });
    backend.checkAgentSetup = (id) =>
      Promise.resolve({
        profileId: id,
        profileName: 'Remembered',
        status: 'passed',
        durationMs: 1,
        items: [],
      });
    useAppStore.setState({
      profiles: [profile],
      adapters: [],
      tools: FOUND_CLIS,
      knownFolders: [],
    });
    const user = userEvent.setup();
    const first = render(<AgentsView />);
    expect(screen.getByText('Setup unchecked')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Check setup' }));
    expect(await screen.findByText('Ready')).toBeInTheDocument();
    first.unmount();

    useSetupCheckStore.setState({ session: {}, last: {} });
    render(<AgentsView />);
    expect(await screen.findByText('Ready')).toBeInTheDocument();
    expect(screen.getByText(/^Checked just now$/)).toBeInTheDocument();
    act(() => {
      useAppStore.setState({ profiles: [{ ...profile, model: 'opus' }] });
    });
    expect(screen.getByText('Check again')).toBeInTheDocument();
    expect(screen.getByText(/the profile changed since/)).toBeInTheDocument();
    expect(screen.queryByText('Ready')).toBeNull();
  });
});

describe('CLI setup help', () => {
  it('shows install commands for missing CLIs and creates a profile from a card', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    useAppStore.setState({
      profiles: [],
      adapters: [
        {
          id: 'gemini',
          displayName: 'Gemini CLI',
          defaultExecutable: 'gemini',
          supportsModelFlag: true,
          supportsSessionResume: false,
          notes: 'Runs Gemini CLI headlessly.',
        },
        {
          id: 'codex',
          displayName: 'Codex',
          defaultExecutable: 'codex',
          supportsModelFlag: true,
          supportsSessionResume: true,
          notes: 'Streams tokens through Codex.',
        },
      ],
      tools: [{ id: 'codex', displayName: 'Codex', installed: true, version: '0.170.0' }],
      knownFolders: [],
    });
    const user = userEvent.setup();
    render(<AgentsView />);
    const search = screen.getByRole('searchbox', { name: 'Search AI agents' });
    await user.type(search, 'gemini');
    const missing = screen.getByRole('article', { name: 'Gemini CLI' });
    expect(within(missing).getByText('npm install -g @google/gemini-cli')).toBeVisible();
    expect(within(missing).getByText('Not checked')).toBeVisible();
    await user.clear(search);
    const codex = screen.getByRole('article', { name: 'Codex' });
    expect(within(codex).getByText('0.170.0')).toBeVisible();
    await user.click(within(codex).getByRole('button', { name: 'Create profile' }));
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(async () =>
      expect((await backend.listAgentProfiles())[0]?.adapter).toBe('codex'),
    );
  });

  it('says in words when an AI has no install command for Windows', async () => {
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    __setMockBackendForTests();
    useAppStore.setState({ profiles: [], adapters: [], tools: [], knownFolders: [] });
    render(<AgentsView />);
    await userEvent
      .setup()
      .type(screen.getByRole('searchbox', { name: 'Search AI agents' }), 'muse code');
    const card = screen.getByRole('article', { name: 'Muse Code' });
    const text = within(card).getByText(/does not work with Orchevia on Windows yet/);
    expect(text.tagName).toBe('P');
    expect(within(card).queryByRole('button', { name: /copy/i })).toBeNull();
    platform.mockRestore();
  });

  it('keeps a missing profile visible and connects it to its plan after refreshing', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    const profile = {
      ...createDefaultProfile('codex'),
      name: 'Night reviewer',
      model: 'test-model',
    };
    await backend.saveAgentProfile(profile);
    const tools = [{ id: 'codex', displayName: 'Codex', installed: false }];
    useAppStore.setState({ tools, profiles: [profile] });
    vi.spyOn(backend, 'detectTools').mockResolvedValue([
      { ...tools[0]!, installed: true },
    ]);
    const user = userEvent.setup();
    render(<AgentsView />);
    const search = screen.getByRole('searchbox', { name: 'Search AI agents' });
    await user.type(search, 'night test-model');
    const agent = screen.getByRole('article', { name: 'Codex' });
    expect(within(agent).getByText('Missing executable')).toBeVisible();
    expect(within(agent).getByRole('button', { name: 'Check setup' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Refresh detection' }));
    await waitFor(() => expect(within(agent).getByText('Installed')).toBeVisible());
    expect(within(agent).queryByText('Missing executable')).not.toBeInTheDocument();
    expect(within(agent).getByText(profile.name)).toBeVisible();
    await user.click(
      within(agent).getByRole('button', { name: 'Plan & usage for Codex' }),
    );
    expect(useAppStore.getState()).toMatchObject({
      view: 'usage',
      pendingSettingsSection: 'usage-plan-codex',
    });
    expect(await backend.listAgentProfiles()).toEqual([profile]);
    useAppStore.getState().setPendingSettingsSection(null);
  });

  it('prefills a Custom CLI profile from a preset', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    useAppStore.setState({
      profiles: [],
      adapters: [],
      tools: FOUND_CLIS,
      knownFolders: [],
    });
    const user = userEvent.setup();
    render(<AgentsView />);
    await user.type(
      screen.getByRole('searchbox', { name: 'Search AI agents' }),
      'copilot',
    );
    const copilot = screen.getByRole('article', { name: 'GitHub Copilot CLI' });
    await user.click(within(copilot).getByRole('button', { name: 'Create profile' }));
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(async () =>
      expect((await backend.listAgentProfiles())[0]).toMatchObject({
        adapter: 'custom',
        name: 'GitHub Copilot CLI',
        executable: 'copilot',
        extraArgs: ['-s', '-p'],
      }),
    );
  });
});

describe('agent profile browser', () => {
  it('follows the app default, and confirms before a profile uses the browser', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    useAppStore.setState({
      profiles: [],
      adapters: [],
      tools: FOUND_CLIS,
      knownFolders: [],
      agentAbilities: { browser: false },
    });
    const user = userEvent.setup();
    render(
      <>
        <AgentsView />
        <ConfirmHost />
      </>,
    );
    await user.click(screen.getByRole('button', { name: '+ New profile' }));
    const browser = screen.getByLabelText('Browser');
    expect(browser).toHaveValue('app');
    expect(
      screen.getByRole('option', { name: 'App default (Claude Code settings decide)' }),
    ).toBeInTheDocument();
    await user.selectOptions(browser, 'on');
    expect(screen.getByText(/run Claude Code with --chrome/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent("Let 'Claude Code — Maker' use your browser?");
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(await backend.listAgentProfiles()).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    await user.click(await screen.findByRole('button', { name: 'Use my browser' }));
    await waitFor(async () => {
      expect((await backend.listAgentProfiles())[0]?.browser).toBe(true);
    });
    const facts = await screen.findByText('Browser');
    expect(facts.nextElementSibling).toHaveTextContent('On');
  });

  it('asks before --chrome in the extra arguments turns the browser on', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    useAppStore.setState({
      profiles: [],
      adapters: [],
      tools: FOUND_CLIS,
      knownFolders: [],
      agentAbilities: { browser: false },
    });
    const user = userEvent.setup();
    render(
      <>
        <AgentsView />
        <ConfirmHost />
      </>,
    );
    await user.click(screen.getByRole('button', { name: '+ New profile' }));
    await user.type(screen.getByLabelText(/Additional arguments/), '--chrome');
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm).toHaveTextContent('use your browser?');
    await user.click(within(confirm).getByRole('button', { name: 'Use my browser' }));
    await waitFor(async () => {
      expect((await backend.listAgentProfiles())[0]?.extraArgs).toEqual(['--chrome']);
    });
    const facts = await screen.findByText('Browser');
    expect(facts.nextElementSibling).toHaveTextContent('On (extra argument)');
  });

  it('offers no browser choice for other CLIs and drops it when the CLI changes', async () => {
    __setMockBackendForTests();
    useAppStore.setState({
      profiles: [],
      adapters: [],
      tools: FOUND_CLIS,
      knownFolders: [],
    });
    const user = userEvent.setup();
    render(<AgentsView />);
    await user.click(screen.getByRole('button', { name: '+ New profile' }));
    await user.selectOptions(screen.getByLabelText('Browser'), 'on');
    await user.selectOptions(screen.getByLabelText('Provider / CLI'), 'codex');
    expect(screen.queryByLabelText('Browser')).toBeNull();
    await user.selectOptions(screen.getByLabelText('Provider / CLI'), 'claude');
    expect(screen.getByLabelText('Browser')).toHaveValue('app');
  });

  it('does not ask again for a new profile that only follows the app browser', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    useAppStore.setState({
      profiles: [],
      adapters: [],
      tools: FOUND_CLIS,
      knownFolders: [],
      agentAbilities: { browser: true },
    });
    const user = userEvent.setup();
    render(
      <>
        <AgentsView />
        <ConfirmHost />
      </>,
    );
    await user.click(screen.getByRole('button', { name: '+ New profile' }));
    expect(
      screen.getByRole('option', { name: 'App default (uses my browser)' }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(async () => {
      expect(await backend.listAgentProfiles()).toHaveLength(1);
    });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('profiles for every kind of work', () => {
  it('offers all eleven roles on each of four installed AIs', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    const tools = [
      ...FOUND_CLIS.map((t) => ({ ...t, installed: true })),
      { id: 'cli-ollama', displayName: 'Ollama', installed: true },
    ];
    useAppStore.setState({ profiles: [], tools, adapters: [], knownFolders: [] });
    const user = userEvent.setup();
    render(<AgentsView />);
    const region = within(
      screen.getByRole('region', { name: 'Profiles for every kind of work' }),
    );
    expect(region.getByText(/Text-only tools get the same roles/)).toBeVisible();
    expect(region.getByText(/Automatic choices/)).toBeVisible();
    await user.click(region.getByRole('button', { name: 'Add 44 profiles' }));
    await waitFor(async () => expect(await backend.listAgentProfiles()).toHaveLength(44));
    const saved = await backend.listAgentProfiles();
    for (const cli of ['Claude Code', 'Codex', 'Gemini CLI', 'Ollama (local models)']) {
      for (const role of WELL_KNOWN_ROLES)
        expect(saved).toContainEqual(
          expect.objectContaining({ role, name: `${cli} — ${roleLabel(role)}` }),
        );
    }
    expect(new Set(saved.map((p) => p.id)).size).toBe(44);
  });

  it('adds the jobs to one chosen provider without duplicating a saved profile', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    const existing = await backend.saveAgentProfile({
      ...createDefaultProfile('codex'),
      role: 'planning',
      name: 'Review plan',
      model: 'my-choice',
    });
    useAppStore.setState({
      profiles: [existing],
      tools: FOUND_CLIS,
      adapters: [],
      knownFolders: [],
    });
    const user = userEvent.setup();
    render(<AgentsView />);
    const section = within(
      screen.getByRole('region', { name: 'Profiles for every kind of work' }),
    );
    await user.selectOptions(section.getByRole('combobox'), 'codex');
    await user.click(section.getByText('Review the profiles and models to add'));
    expect(section.queryByText(/Codex — Planner/)).toBeNull();
    expect(section.getByText('Codex — Analyst (gpt-6.3-astra)')).toBeVisible();
    await user.click(section.getByRole('button', { name: /Add \d+ profiles/ }));
    await waitFor(async () => expect(await backend.listAgentProfiles()).toHaveLength(11));
    const saved = await backend.listAgentProfiles();
    expect(saved.every((p) => p.adapter === 'codex')).toBe(true);
    expect(saved.filter((p) => p.role === 'planning')).toEqual([existing]);
  });

  it('offers the missing ones on the CLI found here, named for the work', async () => {
    localStorage.clear();
    const backend = __setMockBackendForTests();
    const maker = await backend.saveAgentProfile({
      ...createDefaultProfile('claude'),
      role: 'implementation',
    });
    useAppStore.setState({
      profiles: await backend.listAgentProfiles(),
      adapters: [],
      tools: [{ id: 'claude', displayName: 'Claude Code', installed: true }],
      knownFolders: [],
    });
    const user = userEvent.setup();
    render(<AgentsView />);
    expect(
      within(screen.getByRole('article', { name: 'Claude Code' })).getByText(
        'Maker role',
      ),
    ).toBeInTheDocument();
    const section = screen.getByRole('region', {
      name: 'Profiles for every kind of work',
    });
    await user.click(within(section).getByText('Review the profiles and models to add'));
    for (const job of ['Writer', 'Researcher', 'Analyst', 'Designer'])
      expect(section).toHaveTextContent(`Claude Code — ${job}`);
    expect(screen.getByText('Find a CLI to install')).toBeInTheDocument();
    await user.click(within(section).getByRole('button', { name: /^Add \d+ profiles$/ }));
    await waitFor(async () => {
      const names = (await backend.listAgentProfiles()).map((p) => p.name);
      expect(names).toEqual(
        expect.arrayContaining([
          maker.name,
          'Claude Code — Writer',
          'Claude Code — Researcher',
          'Claude Code — Analyst',
          'Claude Code — Designer',
        ]),
      );
    });
    await waitFor(() =>
      expect(
        screen.queryByRole('region', { name: 'Profiles for every kind of work' }),
      ).toBeNull(),
    );
  });

  it('offers nothing until a built-in CLI is found here', () => {
    localStorage.clear();
    __setMockBackendForTests();
    useAppStore.setState({
      profiles: [
        {
          ...createDefaultProfile('custom'),
          name: 'Ollama',
          executable: 'ollama',
          role: 'implementation',
        },
      ],
      adapters: [],
      tools: [],
      knownFolders: [],
    });
    render(<AgentsView />);
    expect(
      screen.queryByRole('region', { name: 'Profiles for every kind of work' }),
    ).toBeNull();
  });

  it('follows the job and provider on a new profile until the user edits the name or model', async () => {
    localStorage.clear();
    __setMockBackendForTests();
    useAppStore.setState({
      profiles: [],
      tools: FOUND_CLIS,
      knownFolders: [],
      adapters: [],
    });
    const user = userEvent.setup();
    render(<AgentsView />);
    await user.click(screen.getByRole('button', { name: '+ New profile' }));
    const name = screen.getByLabelText('Name');
    const role = screen.getByLabelText('Role (default mapping)');
    const model = screen.getByLabelText(/Model \(adapter/);
    await user.selectOptions(role, 'planning');
    expect(name).toHaveValue('Claude Code — Planner');
    expect(model).toHaveValue('fable');
    await user.selectOptions(screen.getByLabelText('Provider / CLI'), 'codex');
    expect(name).toHaveValue('Codex — Planner');
    expect(model).toHaveValue('gpt-6.3-astra');
    await user.clear(name);
    await user.type(name, 'My own name');
    await user.click(screen.getByRole('button', { name: 'gpt-6.2-sol' }));
    await user.selectOptions(role, 'analyst');
    expect(name).toHaveValue('My own name');
    expect(model).toHaveValue('gpt-6.2-sol');
    await user.clear(model);
    await user.selectOptions(role, 'writer');
    expect(model).toHaveValue('');
  });

  it('names each role for its work in the profile editor', async () => {
    __setMockBackendForTests();
    useAppStore.setState({
      profiles: [],
      adapters: [],
      tools: FOUND_CLIS,
      knownFolders: [],
    });
    const user = userEvent.setup();
    render(<AgentsView />);
    await user.click(screen.getByRole('button', { name: '+ New profile' }));
    const role = screen.getByLabelText('Role (default mapping)');
    expect(within(role).getByRole('option', { name: 'Designer' })).toHaveValue(
      'designer',
    );
    await user.selectOptions(role, 'designer');
    expect(
      screen.getByText(/Images, illustrations and other visual work\./),
    ).toBeInTheDocument();
  });
});

describe('new profile picker', () => {
  it('offers only the CLIs found here, presets found here, and Custom CLI', async () => {
    __setMockBackendForTests();
    useAppStore.setState({
      profiles: [],
      adapters: [],
      tools: [
        ...FOUND_CLIS,
        { id: 'cli-ollama', displayName: 'Ollama (local models)', installed: true },
        { id: 'cli-grok', displayName: 'Grok Build', installed: false },
      ],
      knownFolders: [],
    });
    const user = userEvent.setup();
    render(<AgentsView />);
    const picker = screen.getByLabelText<HTMLSelectElement>('AI CLI for new profile');
    expect(Array.from(picker.options).map((o) => o.textContent)).toEqual([
      'Claude Code',
      'Codex',
      'Ollama (local models)',
      'AI service or local model (no program)',
      'Custom CLI (any program)',
    ]);
    expect(picker).toHaveValue('claude');
    // A found preset opens as a prefilled Custom CLI profile.
    await user.selectOptions(picker, 'preset:ollama');
    await user.click(screen.getByRole('button', { name: '+ New profile' }));
    expect(screen.getByLabelText('Executable (required full path)')).toHaveValue(
      'ollama',
    );
  });

  it('starts with an AI service when no AI CLI is found yet', () => {
    __setMockBackendForTests();
    useAppStore.setState({ profiles: [], adapters: [], tools: [], knownFolders: [] });
    render(<AgentsView />);
    const picker = screen.getByLabelText<HTMLSelectElement>('AI CLI for new profile');
    expect(Array.from(picker.options).map((o) => o.value)).toEqual(['direct', 'custom']);
    expect(picker).toHaveValue('direct');
  });
});
