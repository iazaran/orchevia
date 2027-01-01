import type { WorkflowTemplate } from '../lib/generation';
import type { AgentProfile } from '../lib/agents';
import type { AlertChannel } from '../lib/alerts';
import type { McpServerConfig } from '../lib/integrations';
import { afterEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { __setMockBackendForTests, type Backend } from '../lib/backend';
import { useAppStore } from '../store';
import { createDefaultProfile, suggestedProfiles } from '../lib/agents';
import { builtinTemplates } from '../lib/templates';
import { TemplatesView } from './TemplatesView';

afterEach(() => vi.restoreAllMocks());

it('creates a template from pasted workflow JSON with no selected workflow', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  useAppStore.setState({
    builtinTemplates: [],
    userTemplates: [],
    activeWorkflowId: null,
  });
  const before = await backend.listWorkflows();
  render(<TemplatesView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Import…' }));
  const text = JSON.stringify({
    version: 1,
    name: 'Direct template',
    nodes: [
      { key: 'start', type: 'start', config: {} },
      { key: 'end', type: 'end', config: {} },
    ],
    edges: [{ from: 'start', to: 'end' }],
  });
  await user.click(screen.getByRole('textbox', { name: 'The workflow or template' }));
  await user.paste(text);
  await user.click(screen.getByRole('button', { name: 'Import into my library' }));
  expect(
    await screen.findByText("Imported template 'Direct template'."),
  ).toBeInTheDocument();
  await waitFor(() =>
    expect(screen.getByRole('heading', { name: 'Direct template' })).toBeInTheDocument(),
  );
  expect(useAppStore.getState().activeWorkflowId).toBeNull();
  expect(await backend.listWorkflows()).toEqual(before);
});

it('imports a template once, also when it is pressed twice', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  useAppStore.setState({ builtinTemplates: [], userTemplates: [] });
  const once = backend.importTemplate.bind(backend);
  let go = (): void => undefined;
  const wait = new Promise<void>((resolve) => {
    go = resolve;
  });
  const imports = vi.spyOn(backend, 'importTemplate').mockImplementation(async (json) => {
    await wait;
    return once(json);
  });
  render(<TemplatesView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Import…' }));
  await user.click(screen.getByRole('textbox', { name: 'The workflow or template' }));
  await user.paste(
    JSON.stringify({
      version: 1,
      name: 'Only one',
      nodes: [
        { key: 'start', type: 'start', config: {} },
        { key: 'end', type: 'end', config: {} },
      ],
      edges: [{ from: 'start', to: 'end' }],
    }),
  );
  await user.dblClick(screen.getByRole('button', { name: 'Import into my library' }));
  go();
  expect(await screen.findByText("Imported template 'Only one'.")).toBeInTheDocument();
  expect(imports).toHaveBeenCalledOnce();
});

it('leaves invalid pasted JSON editable with a clear validation error', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  useAppStore.setState({
    builtinTemplates: [],
    userTemplates: [],
    activeWorkflowId: null,
  });
  render(<TemplatesView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Import…' }));
  const input = screen.getByRole('textbox', { name: 'The workflow or template' });
  await user.click(input);
  const text = JSON.stringify({ version: 1, name: 'Broken', nodes: [], edges: [] });
  await user.paste(text);
  await user.click(screen.getByRole('button', { name: 'Import into my library' }));
  expect(await screen.findByText('Template workflow has no nodes.')).toBeInTheDocument();
  expect(input).toHaveValue(text);
  expect((await backend.listTemplates()).user).toHaveLength(0);
});

it('lists declared tools the mapped profile lacks right after import', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const reviewer = {
    ...createDefaultProfile('claude'),
    id: 'prof-review',
    name: 'Reviewer',
    role: 'deepReview',
  };
  await backend.saveAgentProfile(reviewer);
  useAppStore.setState({
    builtinTemplates: [],
    userTemplates: [],
    activeWorkflowId: null,
    profiles: [reviewer],
    agentPermissionDefault: 'cliSettings',
  });
  render(<TemplatesView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Import…' }));
  await user.click(screen.getByRole('textbox', { name: 'The workflow or template' }));
  await user.paste(
    JSON.stringify({
      version: 1,
      name: 'Ticket review',
      workflow: {
        version: 1,
        name: 'Ticket review',
        nodes: [
          { key: 'start', type: 'start', config: {} },
          {
            key: 'review',
            type: 'agent',
            role: 'deepReview',
            config: { prompt: 'Review', requiredTools: ['mcp__jira'] },
          },
          { key: 'end', type: 'end', config: {} },
        ],
        edges: [
          { from: 'start', to: 'review' },
          { from: 'review', to: 'end' },
        ],
      },
    }),
  );
  await user.click(screen.getByRole('button', { name: 'Import into my library' }));
  const list = await screen.findByRole('list', { name: 'Not allowed yet' });
  expect(list).toHaveTextContent('Reviewer');
  expect(list).toHaveTextContent('use the app jira');
  expect(screen.getByRole('button', { name: 'Allow these' })).toBeInTheDocument();
  useAppStore.setState({ agentPermissionDefault: null });
});

it('asks for the repository before creating a workflow from a template', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  for (const profile of suggestedProfiles([], ['claude', 'codex']))
    await backend.saveAgentProfile(profile);
  const jira = { id: 'jira', name: 'Jira', command: 'uvx', args: [], enabled: true };
  await backend.saveMcpServer(jira);
  const { builtin } = await backend.listTemplates();
  useAppStore.setState({
    builtinTemplates: builtin,
    userTemplates: [],
    activeWorkflowId: null,
    profiles: await backend.listAgentProfiles(),
    agentPermissionDefault: null,
    mcpServers: [jira],
    knownFolders: [],
    view: 'templates',
  });
  render(<TemplatesView />);
  const user = userEvent.setup();
  const card = screen
    .getByRole('heading', { name: 'Ticket to Draft PR' })
    .closest<HTMLElement>('.template-card');
  if (!card) throw new Error('template card');
  await user.click(within(card).getByRole('button', { name: /^Use template: / }));
  const dialog = await screen.findByRole('dialog', {
    name: 'Use template Ticket to Draft PR',
  });
  const create = within(dialog).getByRole('button', { name: 'Create workflow' });
  await waitFor(() => expect(create).toBeEnabled());
  await user.click(create);
  expect(within(dialog).getByRole('alert')).toHaveTextContent(
    'Choose the folder of the repository first.',
  );
  expect(within(dialog).getByLabelText('Repository folder (required)')).toHaveFocus();
  const jiraPick = within(dialog).getByRole('combobox', {
    name: 'App for Load Jira ticket',
  });
  expect(jiraPick).toHaveValue('');
  const list = vi
    .spyOn(backend, 'mcpListTools')
    .mockResolvedValue([{ name: 'jira_get_issue', description: 'Read ticket' }]);
  await user.click(within(dialog).getByRole('button', { name: 'Check Jira' }));
  await within(dialog).findByRole('option', { name: /Jira · jira_get_issue/ });
  expect(list).toHaveBeenCalledWith('jira');
  expect(jiraPick).toHaveValue('');
  await user.selectOptions(jiraPick, 'jira');
  expect(dialog).toHaveTextContent('Expects the Jira & Confluence or Shortcut setup');
  expect(dialog).toHaveTextContent('Jira ticket key or URL');
  // The one-time agent permissions question comes with the first template.
  expect(dialog).toHaveTextContent('May your AIs do everything without asking?');
  await user.click(
    within(dialog).getByRole('button', { name: 'Allow everything, always' }),
  );
  await waitFor(() =>
    expect(dialog).not.toHaveTextContent('May your AIs do everything without asking?'),
  );
  expect(await backend.getSetting('agents.permissionDefault')).toBe('fullAccess');
  // Full access covers the template's declared tools: nothing left to grant.
  expect(dialog).not.toHaveTextContent('need more than');
  await user.type(
    within(dialog).getByRole('textbox', { name: 'Repository folder (required)' }),
    '/work/shop',
  );
  await user.click(create);
  await waitFor(() => expect(useAppStore.getState().view).toBe('workflows'));
  const created = (await backend.listWorkflows()).find(
    (w) => w.name === 'Ticket to Draft PR',
  );
  expect(created?.definition.defaults?.repoDir).toBe('/work/shop');
  for (const node of created?.definition.nodes.filter((n) => n.type === 'ticket') ?? [])
    expect(node.config.mcpServerId).toBe('jira');
  expect(useAppStore.getState().activeWorkflowId).toBe(created?.id);
  useAppStore.setState({ agentPermissionDefault: null });
});

it('keeps a saved template’s repository and default branch when it is used', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const saved = await backend.saveUserTemplate({
    id: 'user-defaults',
    version: 1,
    name: 'Saved defaults',
    description: 'Runs one command.',
    category: 'general',
    workflow: {
      schemaVersion: 6,
      id: 'tpl-saved',
      name: 'Saved defaults',
      defaults: { repoDir: '/saved/repo', branch: 'develop' },
      nodes: [
        { id: 'start', type: 'start', position: { x: 0, y: 0 }, config: {} },
        {
          id: 'say',
          type: 'command',
          position: { x: 0, y: 100 },
          config: { executable: 'echo', args: ['hi'] },
        },
        { id: 'end', type: 'end', position: { x: 0, y: 200 }, config: {} },
      ],
      edges: [
        { id: 'a', source: 'start', target: 'say' },
        { id: 'b', source: 'say', target: 'end' },
      ],
    },
  });
  useAppStore.setState({
    builtinTemplates: [],
    userTemplates: [saved],
    activeWorkflowId: null,
    profiles: [],
    mcpServers: [],
    knownFolders: ['/elsewhere'],
    view: 'templates',
  });
  render(<TemplatesView />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /^Use template: / }));
  const dialog = await screen.findByRole('dialog', {
    name: 'Use template Saved defaults',
  });
  expect(
    within(dialog).getByRole('textbox', { name: 'Repository folder (required)' }),
  ).toHaveValue('/saved/repo');
  await user.click(within(dialog).getByRole('button', { name: 'Create workflow' }));
  await waitFor(() => expect(useAppStore.getState().view).toBe('workflows'));
  const created = (await backend.listWorkflows()).find(
    (w) => w.name === 'Saved defaults',
  );
  expect(created?.definition.defaults).toEqual({
    repoDir: '/saved/repo',
    branch: 'develop',
  });
});

it('creates an MCP research workflow without asking for a repository', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  for (const profile of suggestedProfiles([], ['claude', 'codex']))
    await backend.saveAgentProfile(profile);
  const fetch = {
    id: 'fetch',
    name: 'Fetch',
    command: 'uvx',
    args: ['mcp-server-fetch'],
    enabled: true,
  };
  await backend.saveMcpServer(fetch);
  const { builtin } = await backend.listTemplates();
  useAppStore.setState({
    builtinTemplates: builtin,
    userTemplates: [],
    activeWorkflowId: null,
    profiles: await backend.listAgentProfiles(),
    agentPermissionDefault: 'cliSettings',
    mcpServers: [fetch],
    knownFolders: ['/somewhere'],
    view: 'templates',
  });
  render(<TemplatesView />);
  const user = userEvent.setup();
  const card = screen
    .getByRole('heading', { name: 'Summarize a Web Page' })
    .closest<HTMLElement>('.template-card');
  if (!card) throw new Error('template card');
  expect(within(card).getByText('App')).toBeInTheDocument();
  await user.click(within(card).getByRole('button', { name: /^Use template: / }));
  const dialog = await screen.findByRole('dialog', {
    name: 'Use template Summarize a Web Page',
  });
  expect(within(dialog).queryByLabelText(/Repository folder/)).toBeNull();
  // Agent steps may still use a folder: offered, not required.
  expect(within(dialog).getByLabelText('Project folder (optional)')).toHaveValue('');
  expect(dialog).toHaveTextContent('Expects the Fetch web pages setup');
  vi.spyOn(backend, 'mcpListTools').mockResolvedValue([
    { name: 'fetch', description: 'Fetch a web page' },
  ]);
  await user.click(within(dialog).getByRole('button', { name: 'Check Fetch' }));
  await within(dialog).findByRole('option', { name: /Fetch · fetch/ });
  await user.selectOptions(
    within(dialog).getByLabelText('App for Fetch the page'),
    'fetch',
  );
  await user.click(within(dialog).getByRole('button', { name: 'Create workflow' }));
  await waitFor(async () => {
    const created = (await backend.listWorkflows()).find(
      (w) => w.name === 'Summarize a Web Page',
    );
    expect(
      created?.definition.nodes.find((n) => n.type === 'mcp')?.config.mcpServerId,
    ).toBe('fetch');
    expect(created?.definition.defaults?.repoDir).toBeUndefined();
  });
});

it('filters templates by kind and search, and content needs no repository', async () => {
  __setMockBackendForTests();
  const { builtinTemplates } = await import('../lib/templates');
  useAppStore.setState({
    builtinTemplates: builtinTemplates(),
    userTemplates: [],
    templateDomain: 'all',
    workspaceRoot: '/home/me/Documents/Orchevia',
    knownFolders: ['/home/me/code/app'],
    tools: [{ id: 'ffmpeg', displayName: 'FFmpeg', installed: false }],
  });
  render(<TemplatesView />);
  // Grouped by kind with nothing filtered.
  expect(
    screen.getByRole('heading', { level: 3, name: 'Content & marketing' }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /^Media & design/ }));
  expect(useAppStore.getState().templateDomain).toBe('media');
  expect(screen.getByRole('heading', { name: 'Social Video Cuts' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Implement a Task' })).toBeNull();
  // FFmpeg is missing on this machine.
  expect(screen.getByTitle(/FFmpeg was not found/)).toHaveTextContent('✕ FFmpeg');
  fireEvent.click(screen.getByRole('button', { name: /^All/ }));
  fireEvent.change(screen.getByLabelText('Search templates'), {
    target: { value: 'launch email' },
  });
  expect(screen.getByRole('heading', { name: 'Product Launch Kit' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Blog Post from a Brief' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Search templates'), {
    target: { value: 'nothing-matches-this' },
  });
  expect(screen.getByText('No template fits.')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Search templates'), {
    target: { value: 'blog post from' },
  });
  fireEvent.click(screen.getByRole('button', { name: /^Use template: / }));
  const dialog = screen.getByRole('dialog', { name: /Use template Blog Post/ });
  // A content template never borrows a code repository.
  const folder = within(dialog).getByLabelText('Project folder (optional)');
  expect(folder).toHaveValue('');
  const workspace = within(dialog).getByText('Project folder · A folder of its own');
  expect(workspace.closest('details')).not.toHaveAttribute('open');
  fireEvent.click(workspace);
  expect(workspace.closest('details')).toHaveAttribute('open');
  expect(folder).toHaveAttribute(
    'placeholder',
    'Empty: a new folder in /home/me/Documents/Orchevia',
  );
  // What it can touch is about the folder that is chosen here.
  fireEvent.change(folder, { target: { value: '/home/me/blog' } });
  await waitFor(() =>
    expect(dialog.querySelector('.touch-details')).toHaveTextContent('files in blog'),
  );
});

it('lets each kind of step pick its profile, falling back to the Maker', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  // A setup from before v0.5.2: a Maker, a planner and a reviewer, no Writer.
  const maker = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    name: 'Claude Opus',
    model: 'opus',
    role: 'implementation',
  });
  const planner = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    name: 'Claude Fable',
    model: 'fable',
    role: 'planning',
  });
  const reviewer = await backend.saveAgentProfile({
    ...createDefaultProfile('codex'),
    name: 'Codex',
    role: 'deepReview',
  });
  const { builtin } = await backend.listTemplates();
  useAppStore.setState({
    builtinTemplates: builtin,
    userTemplates: [],
    templateDomain: 'all',
    activeWorkflowId: null,
    profiles: await backend.listAgentProfiles(),
    agentPermissionDefault: 'fullAccess',
    mcpServers: [],
    knownFolders: [],
    view: 'templates',
  });
  render(<TemplatesView />);
  const user = userEvent.setup();
  const card = screen
    .getByRole('heading', { name: 'Blog Post from a Brief' })
    .closest<HTMLElement>('.template-card');
  if (!card) throw new Error('template card');
  await user.click(within(card).getByRole('button', { name: /^Use template: / }));
  const dialog = await screen.findByRole('dialog', {
    name: 'Use template Blog Post from a Brief',
  });
  const picks = await within(dialog).findByRole('group', {
    name: 'The AIs for this template',
  });
  // Writing steps use the Maker until a Writer profile exists.
  const writer = within(picks).getByLabelText(/Writer · Write the draft/);
  expect(writer).toHaveValue(maker.id);
  expect(within(picks).getByLabelText(/Planner · Outline the post/)).toHaveValue(
    planner.id,
  );
  expect(within(picks).getByLabelText(/Thorough reviewer/)).toHaveValue(reviewer.id);
  expect(
    within(picks).getAllByRole('option', { name: 'Claude Fable (Claude Code · fable)' }),
  ).not.toHaveLength(0);
  // Any profile can do any kind of work.
  await user.selectOptions(writer, planner.id);
  await user.click(within(dialog).getByRole('button', { name: 'Create workflow' }));
  await waitFor(async () => {
    const created = (await backend.listWorkflows()).find(
      (w) => w.name === 'Blog Post from a Brief',
    );
    const profileOf = (id: string): string | undefined =>
      created?.definition.nodes.find((n) => n.id.endsWith(id) || n.label === id)?.config
        .agentProfileId;
    expect(profileOf('Write the draft')).toBe(planner.id);
    expect(profileOf('Outline the post')).toBe(planner.id);
    expect(profileOf('Edit and fact-check')).toBe(reviewer.id);
  });
});

it('waits for a profile choice when no profile can do a kind of step', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    name: 'Reviewer',
    role: 'deepReview',
  });
  const { builtin } = await backend.listTemplates();
  useAppStore.setState({
    builtinTemplates: builtin,
    userTemplates: [],
    templateDomain: 'all',
    profiles: await backend.listAgentProfiles(),
    mcpServers: [],
    knownFolders: [],
  });
  render(<TemplatesView />);
  const user = userEvent.setup();
  const card = screen
    .getByRole('heading', { name: 'Translate a Document' })
    .closest<HTMLElement>('.template-card');
  if (!card) throw new Error('template card');
  await user.click(within(card).getByRole('button', { name: /^Use template: / }));
  const dialog = await screen.findByRole('dialog', {
    name: 'Use template Translate a Document',
  });
  expect(dialog).toHaveTextContent('Document to translate (a file)');
  const writer = await within(dialog).findByLabelText(/Writer · Translate/);
  expect(writer).toHaveValue('');
  const create = within(dialog).getByRole('button', { name: 'Create workflow' });
  expect(within(dialog).queryByRole('alert')).toBeNull();
  await user.click(create);
  const told = within(dialog).getByRole('alert');
  expect(told).toHaveTextContent('Choose an AI first for: Writer.');
  expect(writer).toHaveFocus();
  await user.selectOptions(writer, 'Reviewer (Claude Code)');
  expect(told).not.toBeInTheDocument();
});

it('keeps the setup a new workflow still needs in view after the page changes', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  for (const profile of suggestedProfiles([], ['claude', 'codex']))
    await backend.saveAgentProfile(profile);
  const { builtin } = await backend.listTemplates();
  useAppStore.setState({
    builtinTemplates: builtin,
    userTemplates: [],
    activeWorkflowId: null,
    profiles: await backend.listAgentProfiles(),
    agentPermissionDefault: 'cliSettings',
    mcpServers: [],
    knownFolders: ['/somewhere'],
    uiNotices: [],
    view: 'templates',
  });
  render(<TemplatesView />);
  const user = userEvent.setup();
  const card = screen
    .getByRole('heading', { name: 'Summarize a Web Page' })
    .closest<HTMLElement>('.template-card');
  if (!card) throw new Error('template card');
  await user.click(within(card).getByRole('button', { name: /^Use template: / }));
  const dialog = await screen.findByRole('dialog', {
    name: 'Use template Summarize a Web Page',
  });
  await user.click(within(dialog).getByRole('button', { name: 'Create workflow' }));
  await waitFor(() => expect(useAppStore.getState().view).toBe('workflows'));
  // The Templates page closes as the workflow opens: the warning is app-wide.
  const notice = useAppStore
    .getState()
    .uiNotices.find((n) => n.text?.startsWith('Setup needed for Summarize a Web Page'));
  expect(notice?.variant).toBe('warn');
  expect(notice?.text).toMatch(/: Choose the app\./);
});

it('says which profiles cannot run here when picking them for a template', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const maker = { ...createDefaultProfile('claude'), name: 'Claude — Maker' };
  const codex = { ...createDefaultProfile('codex'), role: 'implementation' };
  await backend.saveAgentProfile(maker);
  await backend.saveAgentProfile(codex);
  const { builtin } = await backend.listTemplates();
  useAppStore.setState({
    builtinTemplates: builtin,
    userTemplates: [],
    activeWorkflowId: null,
    profiles: await backend.listAgentProfiles(),
    agentPermissionDefault: 'cliSettings',
    mcpServers: [],
    knownFolders: ['/somewhere'],
    tools: [
      { id: 'claude', displayName: 'Claude Code', installed: true },
      { id: 'codex', displayName: 'Codex', installed: false },
    ],
    view: 'templates',
  });
  render(<TemplatesView />);
  const user = userEvent.setup();
  const card = screen
    .getByRole('heading', { name: 'Blog Post from a Brief' })
    .closest<HTMLElement>('.template-card');
  if (!card) throw new Error('template card');
  await user.click(within(card).getByRole('button', { name: /^Use template: / }));
  const dialog = await screen.findByRole('dialog', { name: /Use template Blog Post/ });
  const [picker] = await within(dialog).findAllByRole('combobox', { name: /Writer/ });
  if (!picker) throw new Error('role picker');
  const labels = Array.from((picker as HTMLSelectElement).options).map(
    (o) => o.textContent,
  );
  expect(labels.find((l) => l.startsWith('Codex'))).toMatch(/\(not on this computer\)$/);
  expect(labels.find((l) => l.startsWith('Claude — Maker'))).not.toMatch(/not on this/);
  useAppStore.setState({ tools: [] });
});

async function templateSetup(): Promise<{
  backend: ReturnType<typeof __setMockBackendForTests>;
  open: (name: string) => Promise<HTMLElement>;
  user: ReturnType<typeof userEvent.setup>;
  writer: AgentProfile;
  app: McpServerConfig;
  builtin: WorkflowTemplate[];
}> {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const { builtin } = await backend.listTemplates();
  const writer = await backend.saveAgentProfile({
    ...createDefaultProfile('claude'),
    name: 'My Writer',
    role: 'writer',
    bestFor: 'Weekly email',
  });
  const app = await backend.saveMcpServer({
    id: 'a',
    name: 'Demo',
    command: 'demo',
    args: [],
    enabled: true,
  });
  useAppStore.setState({
    builtinTemplates: builtin,
    userTemplates: [],
    profiles: [writer],
    mcpServers: [app],
    tools: [],
    view: 'templates',
    templateDomain: 'all',
    templateQuery: '',
    pendingIntent: null,
    knownFolders: [],
    agentPermissionDefault: 'cliSettings',
  });
  const user = userEvent.setup();
  const open = async (name: string): Promise<HTMLElement> => {
    const card = screen
      .getByRole('heading', { name })
      .closest<HTMLElement>('.template-card');
    if (!card) throw new Error('template card');
    await user.click(within(card).getByRole('button', { name: /^Use template: / }));
    return screen.findByRole('dialog', { name: 'Use template ' + name });
  };
  return { backend, user, open, writer, app, builtin };
}

it('offers shortcuts that need no AI and can turn an empty search result into a draft', async () => {
  const { user } = await templateSetup();
  render(<TemplatesView />);
  const quick = within(screen.getByRole('group', { name: 'Quick start' }));
  await user.click(quick.getByRole('button', { name: /First Workflow/ }));
  expect(await screen.findByRole('dialog', { name: /First Workflow/ })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  await user.click(quick.getByRole('button', { name: /Is My Website Up/ }));
  expect(await screen.findByText(/Start by itself: Every 15 minutes/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  const search = screen.getByLabelText('Search templates');
  fireEvent.change(search, { target: { value: 'prepare a store opening speech' } });
  await user.click(screen.getByRole('button', { name: 'Build with AI' }));
  expect(useAppStore.getState()).toMatchObject({
    view: 'workflows',
    pendingIntent: { kind: 'generate', goal: 'prepare a store opening speech' },
  });
  useAppStore.setState({ pendingIntent: null });
});

it('leaves the search where it is while somebody types, and offers the builder below', async () => {
  const { user } = await templateSetup();
  render(<TemplatesView />);
  const search = screen.getByLabelText('Search templates');
  const filters = search.closest('.template-filters')!;
  const above = filters.previousElementSibling;
  expect(screen.getByRole('region', { name: 'Build with AI' })).toBeInTheDocument();
  await user.type(search, 'invoices folder');
  expect(filters.previousElementSibling).toBe(above);
  const found = screen.getByRole('heading', { name: 'A Table from New Documents' });
  const offer = screen.getByRole('region', { name: 'Build with AI' });
  expect(
    found.compareDocumentPosition(offer) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  await user.click(within(offer).getByRole('button', { name: 'Build with AI' }));
  expect(useAppStore.getState().pendingIntent).toMatchObject({ goal: 'invoices folder' });
  useAppStore.setState({ pendingIntent: null });
});

it('requires an explicit app even with one connection and lets a failed check retry without making a tool call', async () => {
  const { backend, user, open } = await templateSetup();
  const list = vi
    .spyOn(backend, 'mcpListTools')
    .mockRejectedValueOnce(new Error('Offline'))
    .mockResolvedValue([{ name: 'calendar', description: 'List events' }]);
  render(<TemplatesView />);
  const dialog = within(await open('Summarize a Web Page'));
  expect(list).not.toHaveBeenCalled();
  const check = dialog.getByRole('button', { name: 'Check Demo' });
  await user.click(check);
  expect(await dialog.findByText(/Offline/)).toBeVisible();
  await user.click(check);
  expect(await dialog.findByText(/no matching tools/i)).toBeVisible();
  const pick = dialog.getByLabelText('App for Fetch the page');
  expect(pick).toBeDisabled();
  expect(pick).toHaveValue('');
  const role = await dialog.findByLabelText(/Researcher|Planner|Writer|Analyst/);
  await user.selectOptions(role, 'My Writer (Claude Code)');
  await user.click(dialog.getByRole('button', { name: 'Create workflow' }));
  await waitFor(() => expect(useAppStore.getState().view).toBe('workflows'));
  const w = (await backend.listWorkflows()).find(
    (w) => w.name === 'Summarize a Web Page',
  );
  expect(w).toBeDefined();
  expect(
    w?.definition.nodes.find((n) => n.type === 'mcp')?.config.mcpServerId,
  ).toBeUndefined();
});

it('checks the app snapshot again before creating a workflow and keeps the form on failure', async () => {
  const { backend, user, open, app } = await templateSetup();
  vi.spyOn(backend, 'mcpListTools').mockResolvedValue([
    { name: 'fetch', description: 'page' },
  ]);
  render(<TemplatesView />);
  const dialog = within(await open('Summarize a Web Page'));
  await user.click(dialog.getByRole('button', { name: 'Check Demo' }));
  await user.selectOptions(dialog.getByLabelText('App for Fetch the page'), app.id);
  const role = await dialog.findByLabelText(/Researcher|Planner|Writer|Analyst/);
  await user.selectOptions(role, 'My Writer (Claude Code)');
  await backend.saveMcpServer({ ...app, args: ['new-account'] });
  const save = vi.spyOn(backend, 'saveWorkflow');
  await user.click(dialog.getByRole('button', { name: 'Create workflow' }));
  expect(await dialog.findByText(/selected app changed/i)).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  expect(role).toHaveValue(useAppStore.getState().profiles[0]?.id);
  expect(dialog.getByLabelText('App for Fetch the page')).toHaveValue('');
  await user.click(dialog.getByRole('button', { name: 'Check Demo' }));
  await user.selectOptions(dialog.getByLabelText('App for Fetch the page'), app.id);
  await user.click(dialog.getByRole('button', { name: 'Create workflow' }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
});

it('recovers from a failed role lookup without losing the template and retries a failed save once', async () => {
  const { backend, user, open } = await templateSetup();
  vi.spyOn(backend, 'roleMapDefault').mockRejectedValueOnce(
    new Error('Could not read preferences'),
  );
  const save = vi
    .spyOn(backend, 'saveWorkflow')
    .mockRejectedValueOnce(new Error('No space left'));
  render(<TemplatesView />);
  const dialog = within(await open('Notes to a Follow-up Email'));
  expect(await dialog.findByText(/Could not read preferences/)).toBeVisible();
  const create = dialog.getByRole('button', { name: 'Create workflow' });
  expect(create).toBeDisabled();
  await user.click(dialog.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(create).toBeEnabled());
  await user.click(create);
  expect(await dialog.findByText(/No space left/)).toBeVisible();
  await user.click(create);
  await waitFor(() => expect(useAppStore.getState().view).toBe('workflows'));
  expect(save).toHaveBeenCalledTimes(2);
});

it('clears previously checked choices after a failed recheck', async () => {
  const { user, open, backend, app } = await templateSetup();
  vi.spyOn(backend, 'mcpListTools')
    .mockResolvedValueOnce([{ name: 'fetch', description: 'page' }])
    .mockRejectedValue(new Error('Disconnected'));
  render(<TemplatesView />);
  const dialog = within(await open('Summarize a Web Page'));
  await user.click(dialog.getByRole('button', { name: 'Check Demo' }));
  const field = dialog.getByLabelText('App for Fetch the page');
  await user.selectOptions(field, app.id);
  expect(field).toHaveValue(app.id);
  await user.click(dialog.getByRole('button', { name: 'Recheck Demo' }));
  expect(await dialog.findByText(/Disconnected/)).toBeVisible();
  expect(field).toHaveValue('');
  expect(field).toBeDisabled();
});

it('remaps two different checked apps independently and preserves a saved connection', async () => {
  const { user, open, backend, app, builtin } = await templateSetup();
  const second = await backend.saveMcpServer({ ...app, id: 'b', name: 'Team' });
  const base = builtin.find((t) => t.name === 'Summarize a Web Page');
  if (!base) throw new Error('missing sample');
  const wf = structuredClone(base.workflow);
  const first = wf.nodes[1];
  const next = wf.nodes[2];
  if (!first || !next) throw new Error('missing steps');
  wf.name = 'App pair';
  wf.nodes.splice(
    2,
    0,
    { ...first, id: 'team', label: 'Read replies', config: { mcpTool: 'replies' } },
    {
      ...first,
      id: 'fixed',
      label: 'Read archive',
      config: { mcpTool: 'fetch', mcpServerId: 'a' },
    },
  );
  wf.edges = wf.nodes.slice(1).map((n, i) => ({
    source: wf.nodes[i]?.id ?? '',
    target: n.id,
    id: `e${String(i)}`,
    label: 'success',
  }));
  const pair = await backend.saveUserTemplate({
    ...base,
    name: wf.name,
    id: 'pair',
    workflow: wf,
  });
  useAppStore.setState({ userTemplates: [pair], mcpServers: [app, second] });
  vi.spyOn(backend, 'mcpListTools')
    .mockResolvedValueOnce([{ name: 'fetch', description: 'page' }])
    .mockResolvedValueOnce([{ name: 'replies', description: 'read' }]);
  render(<TemplatesView />);
  const dialog = within(await open('App pair'));
  await user.click(dialog.getByRole('button', { name: 'Check Demo' }));
  await user.selectOptions(dialog.getByLabelText('App for Fetch the page'), 'a');
  await user.click(dialog.getByRole('button', { name: 'Check Team' }));
  await user.selectOptions(dialog.getByLabelText('App for Read replies'), 'b');
  expect(dialog.queryByLabelText('App for Read archive')).toBeNull();
  expect(dialog.getByText(/Read archive · Demo/)).toBeVisible();
  await user.selectOptions(
    await dialog.findByLabelText(/Planner/),
    'My Writer (Claude Code)',
  );
  await user.click(dialog.getByRole('button', { name: 'Create workflow' }));
  await waitFor(() => expect(useAppStore.getState().view).toBe('workflows'));
  const created = (await backend.listWorkflows()).find((w) => w.name === 'App pair');
  expect(
    created?.definition.nodes
      .filter((n) => n.type === 'mcp')
      .map((n) => n.config.mcpServerId),
  ).toEqual(['a', 'b', 'a']);
});

it('ignores profile defaults returned after the person opened a different template', async () => {
  const { backend, user, open, writer } = await templateSetup();
  let finish: (map: Record<string, string>) => void = () => {};
  vi.spyOn(backend, 'roleMapDefault')
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue({ writer: writer.id });
  render(<TemplatesView />);
  const first = within(await open('Summarize a Web Page'));
  await user.click(first.getByRole('button', { name: 'Cancel' }));
  const second = within(await open('Notes to a Follow-up Email'));
  const select = await second.findByLabelText(/Writer ·/);
  expect(select).toHaveValue(writer.id);
  await act(async () => {
    finish({});
    await Promise.resolve();
  });
  expect(select).toHaveValue(writer.id);
});

it('lets people choose manually when the saved role defaults are unreadable', async () => {
  const { backend, user, open, writer } = await templateSetup();
  vi.spyOn(backend, 'roleMapDefault').mockRejectedValue(new Error('Unavailable'));
  render(<TemplatesView />);
  const dialog = within(await open('Notes to a Follow-up Email'));
  await user.click(await dialog.findByRole('button', { name: 'Choose manually' }));
  const create = dialog.getByRole('button', { name: 'Create workflow' });
  await user.click(create);
  expect(dialog.getByRole('alert')).toHaveTextContent('Choose an AI first for: Writer.');
  await user.selectOptions(dialog.getByLabelText(/Writer/), writer.id);
  await user.click(create);
  await waitFor(() => expect(useAppStore.getState().view).toBe('workflows'));
});

it('refreshes a changed helper in place and requires an explicit new selection', async () => {
  const { backend, user, open, writer } = await templateSetup();
  const save = vi.spyOn(backend, 'saveWorkflow');
  render(<TemplatesView />);
  const dialog = within(await open('Notes to a Follow-up Email'));
  await dialog.findByText('Weekly email');
  const create = dialog.getByRole('button', { name: 'Create workflow' });
  await backend.saveAgentProfile({
    ...writer,
    name: 'Revised writer',
    extraArgs: ['--test'],
  });
  await user.click(create);
  expect(await dialog.findByText(/the AI changed for/i)).toBeVisible();
  await user.click(create);
  expect(dialog.getByLabelText(/Writer/)).toHaveFocus();
  expect(save).not.toHaveBeenCalled();
  await user.selectOptions(
    dialog.getByLabelText(/Writer/),
    'Revised writer (Claude Code)',
  );
  await user.click(create);
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
});

it('allows creating an unbound workflow while a slow first check is still running', async () => {
  const { backend, user, open, writer } = await templateSetup();
  vi.spyOn(backend, 'mcpListTools').mockReturnValue(new Promise(() => {}));
  render(<TemplatesView />);
  const dialog = within(await open('Summarize a Web Page'));
  await user.selectOptions(
    await dialog.findByLabelText(/Researcher|Planner|Writer|Analyst/),
    writer.id,
  );
  await user.click(dialog.getByRole('button', { name: 'Check Demo' }));
  await user.click(dialog.getByRole('button', { name: 'Create workflow' }));
  await waitFor(() => expect(useAppStore.getState().view).toBe('workflows'));
  const [stored] = await backend.listWorkflows();
  expect(
    stored?.definition.nodes.find((n) => n.type === 'mcp')?.config.mcpServerId,
  ).toBeUndefined();
});

it('offers everyday shortcuts first and a blank workflow for any other field', async () => {
  const { user } = await templateSetup();
  render(<TemplatesView />);
  const quick = within(screen.getByRole('group', { name: 'Quick start' })).getAllByRole(
    'button',
  );
  expect(quick[0]).toHaveTextContent('A Draft Reply for Every Mail');
  expect(quick[1]).toHaveTextContent('Morning News Brief');
  await user.click(quick[0]!);
  expect(
    await screen.findByRole('dialog', {
      name: 'Use template A Draft Reply for Every Mail',
    }),
  ).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  await user.click(screen.getByRole('button', { name: 'Start from scratch' }));
  expect(useAppStore.getState().pendingIntent).toEqual({ kind: 'new' });
  expect(useAppStore.getState().view).toBe('workflows');
});

it('goes on with the form of the start, and only when the person wants it', async () => {
  const { backend, user, open } = await templateSetup();
  render(<TemplatesView />);
  const dialog = within(await open('Invoices from Mail into a Table'));
  // The mail brings all its inputs, so nothing else is asked.
  expect(dialog.queryByText(/fill in|Each run asks for/)).toBeNull();
  const create = dialog.getByRole('button', { name: 'Create and set the start' });
  const helper = 'My Writer (Claude Code)';
  await user.selectOptions(await dialog.findByLabelText(/Analyst/), helper);
  // Without the folder it says so and goes there.
  await user.click(create);
  const told = dialog.getByRole('alert');
  expect(told).toHaveTextContent('Choose the folder for the files first.');
  const folder = dialog.getByLabelText('Folder for the files');
  expect(folder).toHaveFocus();
  expect(await backend.listWorkflows()).toHaveLength(1);
  await user.type(folder, '/home/ana/Invoices');
  expect(told).not.toBeInTheDocument();
  await user.click(create);
  await waitFor(() => expect(useAppStore.getState().view).toBe('automations'));
  const stored = (await backend.listWorkflows()).find(
    (w) => w.name === 'Invoices from Mail into a Table',
  );
  expect(stored?.definition.defaults?.repoDir).toBe('/home/ana/Invoices');
  expect(useAppStore.getState().pendingAutomation).toMatchObject({
    kind: 'watcher',
    workflowId: stored?.id,
    preset: { kind: 'newMail', repoDir: '/home/ana/Invoices' },
  });
  useAppStore.setState({ pendingAutomation: null, view: 'templates' });

  const page = within(await open('Tell Me When a Page Shows It'));
  expect(page.getByText('Next you also fill in')).toBeVisible();
  expect(page.queryByText('New text')).toBeNull();
  await user.click(page.getByRole('checkbox', { name: /Start by itself/ }));
  expect(page.getByText('Each run asks for')).toBeVisible();
  expect(page.getByText('New text')).toBeVisible();
  const boxes = await page.findAllByRole('combobox');
  await user.selectOptions(
    boxes.find(({ id }) => id !== 'tpl-send-to')!,
    helper,
  );
  await user.click(page.getByRole('button', { name: 'Create workflow' }));
  await waitFor(() => expect(useAppStore.getState().view).toBe('workflows'));
  expect(useAppStore.getState().pendingAutomation).toBeNull();
});

it('brings made-up examples along and offers to test the workflow with them', async () => {
  const { backend, user, open } = await templateSetup();
  useAppStore.setState({ uiNotices: [] });
  render(<TemplatesView />);
  const dialog = within(await open('A Draft Reply for Every Mail'));
  expect(dialog.getByText('It comes with made-up examples.')).toBeVisible();
  expect(dialog.getByText('A discount that nobody confirmed')).toBeVisible();
  const boxes = await dialog.findAllByRole('combobox');
  for (const box of boxes)
    if (within(box).queryByRole('option', { name: 'My Writer (Claude Code)' }) !== null)
      await user.selectOptions(box, 'My Writer (Claude Code)');
  const byItself = dialog.queryByRole('checkbox', { name: /Start by itself/ });
  if (byItself !== null) await user.click(byItself);
  await user.click(dialog.getByRole('button', { name: 'Create workflow' }));
  await waitFor(() => expect(useAppStore.getState().view).toBe('workflows'));
  const id = useAppStore.getState().activeWorkflowId ?? '';
  expect(await backend.listExamples(id)).toHaveLength(5);

  act(() => useAppStore.setState({ view: 'home' }));
  expect(screen.getByText(/has 5 made-up examples/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Test it' }));
  expect(useAppStore.getState()).toMatchObject({
    view: 'workflows',
    activeWorkflowId: id,
    pendingIntent: { kind: 'examples' },
  });
  useAppStore.setState({ pendingIntent: null, uiNotices: [] });
});

it('keeps drafts and invoices for the person, unless they choose a service', async () => {
  const { backend, user, open } = await templateSetup();
  const team = {
    id: 'team',
    kind: 'slack',
    name: 'Team',
    enabled: true,
    target: 'hooks.slack.com',
  } as const;
  backend.listAlertChannels = () => Promise.resolve([team]);
  render(<TemplatesView />);
  const sent = async (choice?: string): Promise<unknown[]> => {
    useAppStore.setState({ view: 'templates' });
    const dialog = within(await open('Is My Website Up?'));
    const to = dialog.getByLabelText('Where should it tell you?');
    expect(to).toHaveDisplayValue('Only my Inbox in Orchevia');
    await dialog.findByRole('option', { name: 'Team' });
    if (choice !== undefined) await user.selectOptions(to, choice);
    await user.click(dialog.getByRole('button', { name: 'Create and set the start' }));
    await waitFor(() => expect(useAppStore.getState().view).toBe('automations'));
    const made = (await backend.listWorkflows()).filter(
      ({ name }) => name === 'Is My Website Up?',
    );
    const newest = made.find(({ id }) => !known.has(id));
    known.add(newest?.id ?? '');
    return (newest?.definition.nodes ?? [])
      .filter(({ type }) => type === 'message')
      .map(({ config }) => config.sendTo);
  };
  const known = new Set((await backend.listWorkflows()).map(({ id }) => id));
  expect(await sent()).toEqual(['inbox']);
  expect(await sent('Team')).toEqual([team.id]);
  expect(await sent('My Inbox and every service I turned on')).toEqual([undefined]);
});

it('adds a service on top of the window, chooses it and loses nothing', async () => {
  const { backend, user, open } = await templateSetup();
  const saved: AlertChannel[] = [];
  backend.listAlertChannels = () => Promise.resolve([...saved]);
  backend.saveAlertChannel = (channel) => {
    const next = { ...channel, id: `s${String(saved.length + 1)}` };
    saved.push(next);
    return Promise.resolve(next);
  };
  const test = vi.fn(() => Promise.resolve());
  backend.testAlertChannel = test;
  render(<TemplatesView />);
  useAppStore.setState({ view: 'templates' });
  const dialog = within(await open('Morning News Brief'));
  await user.selectOptions(dialog.getByLabelText('Language of the results'), 'fr');
  const add = async (name: string): Promise<void> => {
    await user.click(await dialog.findByRole('button', { name: 'Add a service' }));
    const form = within(
      await screen.findByRole('dialog', { name: 'Add a service for alerts' }),
    );
    await user.type(form.getByLabelText('Name (optional)'), name);
    await user.click(form.getByRole('button', { name: 'Save and send a test' }));
  };
  expect(
    await dialog.findByText(/reach your phone.*not about a mailbox that a workflow/),
  ).toBeVisible();
  await add('My phone');
  const to = dialog.getByLabelText('Where should it tell you?');
  await waitFor(() => expect(to).toHaveDisplayValue('My phone'));
  expect(await dialog.findByText('Sent a test to My phone.')).toBeVisible();
  expect(test).toHaveBeenLastCalledWith('s1');
  expect(useAppStore.getState().view).toBe('templates');
  expect(dialog.getByLabelText('Language of the results')).toHaveValue('fr');
  expect(dialog.queryByText(/reach your phone/)).toBeNull();

  // The next one too, and a test that does not arrive is told here.
  test.mockRejectedValueOnce('The server does not know this address.');
  await add('Team');
  await waitFor(() => expect(to).toHaveDisplayValue('Team'));
  expect(
    await dialog.findByText(
      /^The test to Team did not arrive\. The server does not know/,
    ),
  ).toBeVisible();
  expect(dialog.getByRole('option', { name: 'My phone' })).toBeInTheDocument();
});

it('ships no message that goes to a service nobody chose', async () => {
  const { builtin } = await templateSetup();
  const steps = builtin.flatMap(({ workflow }) => workflow.nodes);
  const all = steps.filter(({ type }) => type === 'message');
  // A reply draft waits in the mailbox that the mail came to.
  const messages = all.filter(({ config }) => config.draft === undefined);
  expect(all.filter(({ config }) => config.draft !== undefined)).toHaveLength(1);
  expect(messages.length).toBeGreaterThan(5);
  expect(messages.every(({ config }) => config.sendTo === 'inbox')).toBe(true);
});

it('keeps software before other matching templates when searching across fields', async () => {
  const { builtin } = await templateSetup();
  const templates = ['quick-follow-up', 'review-pr'].map((id) => ({
    ...builtin.find((template) => template.id === id)!,
    description: 'A shared keyword',
  }));
  useAppStore.setState({ builtinTemplates: templates, templateQuery: 'keyword' });
  render(<TemplatesView />);
  const headings = screen.getAllByRole('heading', { level: 3 });
  expect(headings[0]).toHaveTextContent('Review Pull Request');
  expect(headings[1]).toHaveTextContent('Notes to a Follow-up Email');
});

it('asks for the language of the results where a template writes for people', async () => {
  const { backend, user, open } = await templateSetup();
  render(<TemplatesView />);
  const dialog = within(await open('Notes to a Follow-up Email'));
  const language = dialog.getByRole('combobox', { name: 'Language of the results' });
  expect(language).toHaveValue('automatic');
  await user.selectOptions(language, 'nl');
  const create = dialog.getByRole('button', { name: 'Create workflow' });
  await waitFor(() => expect(create).toBeEnabled());
  await user.click(create);
  await waitFor(() => expect(useAppStore.getState().view).toBe('workflows'));
  const made = (await backend.listWorkflows()).find(
    ({ name }) => name === 'Notes to a Follow-up Email',
  );
  expect(made?.definition.defaults?.language).toBe('nl');

  // Code keeps the language of its repository, so there is nothing to choose.
  act(() => {
    useAppStore.setState({ view: 'templates' });
  });
  const code = within(await open('Refactor'));
  expect(code.queryByLabelText('Language of the results')).toBeNull();
});

it('proposes only a folder that is a repository, and else leaves it empty', async () => {
  const backend = __setMockBackendForTests();
  const branches = vi
    .spyOn(backend as Backend, 'gitBranches')
    .mockImplementation((folder) =>
      folder === '/work/site'
        ? Promise.resolve({ current: 'main', branches: ['main'] })
        : Promise.reject(new Error('Not a git repository.')),
    );
  useAppStore.setState({
    builtinTemplates: builtinTemplates(),
    userTemplates: [],
    templateDomain: 'all',
    templateQuery: 'Ticket to Draft PR',
    tools: [],
    knownFolders: ['/home/ana/Invoices', '/work/site'],
    view: 'templates',
  });
  render(<TemplatesView />);
  const user = userEvent.setup();
  const open = async (): Promise<HTMLElement> => {
    await user.click(
      screen.getByRole('button', { name: 'Use template: Ticket to Draft PR' }),
    );
    return screen.findByRole('dialog', { name: 'Use template Ticket to Draft PR' });
  };
  const field = (): HTMLElement => screen.getByLabelText('Repository folder (required)');
  await open();
  await waitFor(() => expect(field()).toHaveValue('/work/site'));
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  useAppStore.setState({ knownFolders: ['/home/ana/Invoices'] });
  branches.mockClear();
  await open();
  await waitFor(() => expect(branches).toHaveBeenCalledWith('/home/ana/Invoices'));
  expect(field()).toHaveValue('');
});

it('keeps the setup while the person connects an AI, which then does the steps', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const templates = builtinTemplates();
  useAppStore.setState({
    builtinTemplates: templates,
    userTemplates: [],
    profiles: [],
    templateQuery: '',
    templateDomain: 'all',
    view: 'templates',
  });
  render(<TemplatesView />);
  const user = userEvent.setup();
  await user.click(
    screen.getByRole('button', { name: 'Use template: Answers to Reviews' }),
  );
  const dialog = await screen.findByRole('dialog');
  await user.click(await within(dialog).findByRole('button', { name: 'Connect an AI' }));
  expect(useAppStore.getState()).toMatchObject({
    connectAiOpen: true,
    view: 'templates',
  });
  const [helper] = suggestedProfiles([], ['claude'], ['generalPurpose']);
  if (helper === undefined) throw new Error('helper');
  await backend.saveAgentProfile(helper);
  await act(() => useAppStore.getState().refreshProfiles());
  await user.click(
    await within(dialog).findByRole('button', { name: 'Create workflow' }),
  );
  await waitFor(() => expect(useAppStore.getState().view).toBe('workflows'));
});
