import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentRulesSection, AppsView, ToolsView } from './EnvironmentView';
import { useAppStore } from '../store';
import { __setMockBackendForTests, getBackend } from '../lib/backend';
import { BUSINESS_APPS, isOwnApp } from '../lib/business-apps';
import { ConfirmHost } from './ConfirmDialog';
import { MCP_PRESETS } from '../lib/integrations';

afterEach(() => vi.restoreAllMocks());

it('checks only the presence of the Slack token variables', async () => {
  const backend = __setMockBackendForTests();
  const check = vi.spyOn(backend, 'mcpEnvPresent');
  useAppStore.setState({ mcpServers: [], tools: [], adapters: [], profiles: [] });
  render(<AppsView />);
  fireEvent.click(screen.getByRole('button', { name: '+ Add an app' }));
  // Slack has ready actions too, and its window shows both ways.
  fireEvent.change(screen.getByLabelText('Search apps'), { target: { value: 'slack' } });
  fireEvent.click(screen.getByRole('button', { name: /^Slack/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Set it up for AI steps' }));
  fireEvent.click(screen.getByRole('button', { name: 'Check if Orchevia sees them' }));
  expect(check).toHaveBeenCalledWith(['SLACK_MCP_XOXP_TOKEN', 'SLACK_MCP_XOXB_TOKEN']);
  expect(await screen.findByText(/✕ SLACK_MCP_XOXB_TOKEN/)).toBeInTheDocument();
});

it('prefills Google Workspace in the server form and waits for Save and an explicit check', async () => {
  const backend = __setMockBackendForTests();
  const save = vi.spyOn(backend, 'saveMcpServer');
  const check = vi.spyOn(backend, 'mcpCheckServer');
  useAppStore.setState({ mcpServers: [], tools: [], adapters: [], profiles: [] });
  render(<AppsView />);
  // The full list lives in the server form; the page offers popular ones as tiles.
  expect(screen.queryByRole('button', { name: 'Set up Google Workspace' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '+ Add an app' }));
  const editor = screen.getByRole('dialog', { name: 'App' });
  fireEvent.change(within(editor).getByLabelText('Search apps'), {
    target: { value: 'gmail' },
  });
  fireEvent.click(
    within(editor).getByRole('button', { name: 'Set up Google Workspace' }),
  );
  expect(within(editor).getByLabelText('Command')).toHaveValue('uvx');
  expect(within(editor).getByLabelText(/What the command gets/)).toHaveValue(
    'workspace-mcp\n--tools\ngmail\ndrive\ncalendar\ndocs\nsheets\n--read-only',
  );
  expect(within(editor).getByText(/export GOOGLE_OAUTH_CLIENT_ID=/)).toBeInTheDocument();
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(within(editor).getByRole('button', { name: 'Save app' }));
  await screen.findByText("Saved 'Google Workspace'.");
  expect(save).toHaveBeenCalledTimes(1);
  expect(check).not.toHaveBeenCalled();
});

it('refuses to save a setup until its placeholder is replaced', async () => {
  const backend = __setMockBackendForTests();
  const save = vi.spyOn(backend, 'saveMcpServer');
  useAppStore.setState({ mcpServers: [], tools: [], adapters: [], profiles: [] });
  render(<AppsView />);
  fireEvent.click(screen.getByRole('button', { name: '+ Add an app' }));
  fireEvent.click(screen.getByRole('button', { name: 'Set up Filesystem' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save app' }));
  expect(
    await screen.findByText(/Replace \/path\/to\/folder in the arguments/),
  ).toBeInTheDocument();
  expect(save).not.toHaveBeenCalled();
});

it('shows the setup guide again when editing a server made from a preset', () => {
  __setMockBackendForTests();
  const server = {
    id: 'm1',
    name: 'Docs',
    command: 'uvx',
    args: ['mcp-server-fetch'],
    enabled: true,
  };
  useAppStore.setState({ mcpServers: [server], tools: [], adapters: [], profiles: [] });
  render(<AppsView />);
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const editor = screen.getByRole('dialog', { name: 'App' });
  expect(within(editor).getByText('Fetch web pages')).toBeInTheDocument();
  expect(within(editor).getByLabelText('Name')).toHaveValue('Docs');
});

it('checks an MCP server only when asked and shows what to do next', async () => {
  const backend = __setMockBackendForTests();
  const server = {
    id: 'jira',
    name: 'Jira MCP',
    command: 'uvx',
    args: ['mcp-atlassian'],
    enabled: true,
  };
  await backend.saveMcpServer(server);
  const check = vi.spyOn(backend, 'mcpCheckServer');
  useAppStore.setState({ mcpServers: [server], tools: [], adapters: [], profiles: [] });
  render(<AppsView />);
  expect(check).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Check this app' }));
  const list = await screen.findByRole('list', { name: 'Check of Jira MCP' });
  expect(check).toHaveBeenCalledWith('jira');
  expect(within(list).getByText('Program found')).toBeInTheDocument();
  expect(
    within(list).getByText('Run the desktop app to check this server.'),
  ).toBeInTheDocument();
  expect(within(list).getAllByText('Skipped')).toHaveLength(3);
});

it('names the server when listing its tools fails', async () => {
  const backend = __setMockBackendForTests();
  vi.spyOn(backend, 'mcpListTools').mockRejectedValue(new Error('spawn uvx ENOENT'));
  useAppStore.setState({
    mcpServers: [{ id: 'jira', name: 'Jira', command: 'uvx', args: [], enabled: true }],
    tools: [],
    adapters: [],
    profiles: [],
  });
  render(<AppsView />);
  fireEvent.click(screen.getByRole('button', { name: 'List tools' }));
  expect(
    await screen.findByText(/Listing tools for Jira failed: .*spawn uvx ENOENT/),
  ).toBeInTheDocument();
});

it('shows a setup that is there already as set up, even under an old name', () => {
  __setMockBackendForTests();
  // The v0.3.0 "Jira" setup: no --read-only, and the old name.
  const jira = {
    id: 'mcp-old',
    name: 'Jira',
    command: 'uvx',
    args: ['mcp-atlassian'],
    enabled: true,
  };
  useAppStore.setState({ mcpServers: [jira], tools: [], adapters: [], profiles: [] });
  render(<AppsView />);
  fireEvent.click(screen.getByRole('button', { name: '+ Add an app' }));
  const editor = screen.getByRole('dialog', { name: 'App' });
  expect(
    within(editor).queryByRole('button', { name: 'Set up Jira & Confluence' }),
  ).toBeNull();
  expect(
    within(editor).getByRole('button', { name: 'Set up Notion' }),
  ).toBeInTheDocument();
  expect(
    within(editor).getByRole('button', { name: 'Jira & Confluence, set up' }),
  ).toHaveTextContent('You have it as “Jira”.');
  // It leads to what is there, and to a second one.
  fireEvent.click(
    within(editor).getByRole('button', { name: 'Jira & Confluence, set up' }),
  );
  fireEvent.click(within(editor).getByRole('button', { name: 'Open “Jira”' }));
  expect(within(editor).getByLabelText('Name')).toHaveValue('Jira');
  expect(within(editor).getByLabelText(/What the command gets/)).toHaveValue(
    'mcp-atlassian',
  );
});

it('sets up a second one of an app that is there already', () => {
  __setMockBackendForTests();
  const slack = MCP_PRESETS.find(({ id }) => id === 'slack');
  if (slack === undefined) throw new Error('fixture');
  useAppStore.setState({
    mcpServers: [
      {
        id: 's',
        name: slack.name,
        command: slack.command,
        args: [...slack.args],
        enabled: true,
      },
    ],
    tools: [],
    adapters: [],
    profiles: [],
  });
  render(<AppsView />);
  fireEvent.click(screen.getByRole('button', { name: '+ Add an app' }));
  fireEvent.change(screen.getByLabelText('Search apps'), { target: { value: 'slack' } });
  fireEvent.click(screen.getByRole('button', { name: /^Slack/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Set up another one' }));
  expect(screen.getByLabelText('Name')).toHaveValue('Slack (2)');
});

it('offers to update a server saved from an older setup, and saves it under the same id', async () => {
  const backend = __setMockBackendForTests();
  const jira = {
    id: 'mcp-old',
    name: 'Jira',
    command: 'uvx',
    args: ['mcp-atlassian'],
    enabled: true,
  };
  await backend.saveMcpServer(jira);
  const save = vi.spyOn(backend, 'saveMcpServer');
  useAppStore.setState({ mcpServers: [jira], tools: [], adapters: [], profiles: [] });
  render(<AppsView />);
  expect(screen.getByText('From the Jira & Confluence setup')).toBeInTheDocument();
  const changes = screen.getByRole('list', { name: 'Changes to Jira' });
  expect(changes).toHaveTextContent('Name: “Jira” → becomes “Jira & Confluence”');
  expect(changes).toHaveTextContent(
    'Command: uvx mcp-atlassian → becomes uvx mcp-atlassian --read-only',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Review the update' }));
  const editor = screen.getByRole('dialog', { name: 'App' });
  expect(within(editor).getByLabelText('Name')).toHaveValue('Jira & Confluence');
  expect(within(editor).getByLabelText(/What the command gets/)).toHaveValue(
    'mcp-atlassian\n--read-only',
  );
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(within(editor).getByRole('button', { name: 'Save app' }));
  await screen.findByText("Saved 'Jira & Confluence'.");
  expect(save).toHaveBeenCalledWith(
    {
      id: 'mcp-old',
      name: 'Jira & Confluence',
      command: 'uvx',
      args: ['mcp-atlassian', '--read-only'],
      enabled: true,
    },
    jira,
  );
});

it('keeps an older server as it is once the update is dismissed', () => {
  __setMockBackendForTests();
  localStorage.clear();
  const jira = {
    id: 'j',
    name: 'Jira',
    command: 'uvx',
    args: ['mcp-atlassian'],
    enabled: true,
  };
  useAppStore.setState({ mcpServers: [jira], tools: [], adapters: [], profiles: [] });
  const { unmount } = render(<AppsView />);
  fireEvent.click(screen.getByRole('button', { name: "Keep 'Jira' as it is" }));
  expect(screen.queryByRole('button', { name: 'Review the update' })).toBeNull();
  unmount();
  render(<AppsView />);
  expect(screen.queryByRole('button', { name: 'Review the update' })).toBeNull();
  localStorage.clear();
});

it('hides a listed tool list and a check result again with the same button', async () => {
  const backend = __setMockBackendForTests();
  vi.spyOn(backend, 'mcpListTools').mockResolvedValue([
    { name: 'jira_get_issue', description: 'Get a Jira issue' },
  ]);
  const server = { id: 'jira', name: 'Jira', command: 'uvx', args: [], enabled: true };
  await backend.saveMcpServer(server);
  useAppStore.setState({ mcpServers: [server], tools: [], adapters: [], profiles: [] });
  render(<AppsView />);
  fireEvent.click(screen.getByRole('button', { name: 'List tools' }));
  expect(await screen.findByText('jira_get_issue')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Hide tools' }));
  expect(screen.queryByText('jira_get_issue')).toBeNull();
  expect(screen.getByRole('button', { name: 'List tools' })).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Check this app' }));
  await screen.findByRole('list', { name: 'Check of Jira' });
  fireEvent.click(screen.getByRole('button', { name: 'Hide check' }));
  expect(screen.queryByRole('list', { name: 'Check of Jira' })).toBeNull();
});

it('shows a new offer for a server after an earlier one was dismissed', () => {
  __setMockBackendForTests();
  localStorage.clear();
  const jira = {
    id: 'j',
    name: 'Jira',
    command: 'uvx',
    args: ['mcp-atlassian'],
    enabled: true,
  };
  useAppStore.setState({ mcpServers: [jira], tools: [], adapters: [], profiles: [] });
  render(<AppsView />);
  fireEvent.click(screen.getByRole('button', { name: "Keep 'Jira' as it is" }));
  expect(screen.queryByRole('button', { name: 'Review the update' })).toBeNull();
  // The user adds --read-only themselves: only the old name is left to offer.
  act(() => {
    useAppStore.setState({
      mcpServers: [{ ...jira, args: ['mcp-atlassian', '--read-only'] }],
    });
  });
  expect(screen.getByRole('list', { name: 'Changes to Jira' })).toHaveTextContent(
    'Name: “Jira” → becomes “Jira & Confluence”',
  );
  localStorage.clear();
});

it('shows every setup of a category as set up when all of them are there', () => {
  __setMockBackendForTests();
  const servers = MCP_PRESETS.filter(
    (preset) => preset.category === 'Code & tickets',
  ).map((preset) => ({
    id: preset.id,
    name: preset.name,
    command: preset.command,
    args: [...preset.args],
    enabled: true,
  }));
  useAppStore.setState({ mcpServers: servers, tools: [], adapters: [], profiles: [] });
  render(<AppsView />);
  fireEvent.click(screen.getByRole('button', { name: '+ Add an app' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Code & tickets' }));
  // A service with ready actions and an MCP setup has one shared tile.
  const shared = servers.filter((s) => BUSINESS_APPS.some((a) => a.id === s.id));
  expect(screen.getAllByText('Set up for AI steps')).toHaveLength(shared.length);
  expect(screen.getAllByRole('button', { name: /, set up$/ })).toHaveLength(
    servers.length - shared.length,
  );
  expect(screen.queryByText(/There is no ready setup/)).toBeNull();
});

it('chooses where folderless steps run and lists media tools apart', async () => {
  const backend = __setMockBackendForTests();
  useAppStore.setState({
    mcpServers: [],
    adapters: [],
    profiles: [],
    workspaceRoot: '~/Documents/Orchevia',
    tools: [
      { id: 'git', displayName: 'Git', installed: true },
      { id: 'ffmpeg', displayName: 'FFmpeg', installed: false },
    ],
  });
  // One command, for the system of the computer that runs the workflows.
  const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
  const { unmount } = render(<ToolsView />);
  expect(screen.getByText('brew install ffmpeg')).toBeInTheDocument();
  unmount();
  platform.mockReturnValue('Linux x86_64');
  render(<ToolsView />);
  platform.mockRestore();
  const media = screen.getByRole('heading', { name: 'Media and documents' });
  expect(media).toBeInTheDocument();
  expect(screen.getByText('sudo apt install ffmpeg')).toBeInTheDocument();
  expect(screen.queryByText(/brew|winget/)).toBeNull();
  const workspace = screen.getByRole('region', { name: 'Workspace' });
  const field = within(workspace).getByLabelText(/Folder for the files of workflows/);
  fireEvent.change(field, { target: { value: 'relative/folder' } });
  fireEvent.click(within(workspace).getByRole('button', { name: 'Save folder' }));
  await waitFor(() => {
    expect(noticeTexts()).toContain('The workspace folder must be an absolute path.');
  });
  expect(await backend.getSetting('workspace.root')).toBeNull();
  fireEvent.change(field, { target: { value: '/data/orchevia' } });
  fireEvent.click(within(workspace).getByRole('button', { name: 'Save folder' }));
  await waitFor(() => {
    expect(noticeTexts()).toContain('Saved. New runs use this folder.');
  });
  expect(await backend.getSetting('workspace.root')).toBe('/data/orchevia');
  expect(useAppStore.getState().workspaceRoot).toBe('/data/orchevia');
  fireEvent.click(
    within(workspace).getByRole('button', { name: 'Use the usual folder' }),
  );
  await waitFor(() => {
    expect(noticeTexts()).toContain('New runs use the usual folder again.');
  });
  expect(useAppStore.getState().workspaceRoot).toBe('~/Documents/Orchevia');
});

function noticeTexts(): string[] {
  return useAppStore.getState().uiNotices.map((n) => n.text ?? '');
}

it('keeps page actions in the Settings header and the setup guide in the hint', () => {
  __setMockBackendForTests();
  useAppStore.setState({ mcpServers: [], tools: [], adapters: [], profiles: [] });
  render(<AppsView />);
  expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
  const newServer = screen.getByRole('button', { name: '+ Add an app' });
  expect(newServer.parentElement).toHaveClass('topbar-actions');
  const tabs = screen.getByRole('navigation', { name: 'Settings sections' });
  expect(within(tabs).getByRole('button', { name: 'Apps' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  expect(screen.getByRole('button', { name: 'Guide' }).closest('p')).toHaveClass(
    'section-hint',
  );
  expect(
    screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent),
  ).toEqual([
    'Apps',
    'Messages',
    'Mailboxes',
    'Business apps',
    'Apps for your AI (0)',
    'Popular apps for your AI',
    'Let other AIs use your workflows',
  ]);
});

it('offers popular apps as one-click tiles until they are set up', () => {
  __setMockBackendForTests();
  useAppStore.setState({ mcpServers: [], tools: [], adapters: [], profiles: [] });
  const { unmount } = render(<AppsView />);
  const popular = screen.getByRole('region', { name: 'Popular apps for your AI' });
  expect(within(popular).getAllByRole('button')).toHaveLength(9);
  fireEvent.click(within(popular).getByRole('button', { name: 'Add GitHub' }));
  const editor = screen.getByRole('dialog', { name: 'App' });
  expect(within(editor).getByLabelText('Name')).toHaveValue('GitHub');
  unmount();

  const github = MCP_PRESETS.find((preset) => preset.id === 'github');
  if (github === undefined) throw new Error('GitHub setup expected');
  useAppStore.setState({
    mcpServers: [
      {
        id: 'gh',
        name: 'GitHub',
        command: github.command,
        args: [...github.args],
        enabled: true,
      },
    ],
  });
  render(<AppsView />);
  expect(screen.queryByRole('button', { name: 'Add GitHub' })).toBeNull();
  // The last tile opens the full list.
  fireEvent.click(
    screen.getByRole('button', {
      name: new RegExp(`All ${String(MCP_PRESETS.length)} setups`),
    }),
  );
  expect(screen.getByLabelText('Search apps')).toBeInTheDocument();
});

it('lists Git, the media tools and the workspace folder on Tools & folders', () => {
  __setMockBackendForTests();
  useAppStore.setState({
    mcpServers: [],
    adapters: [],
    profiles: [],
    tools: [{ id: 'ffmpeg', displayName: 'FFmpeg', installed: true }],
  });
  render(<ToolsView />);
  expect(
    screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent),
  ).toEqual([
    'Tools & folders',
    'Git and GitHub',
    'Media and documents',
    'Workspace',
    'Undo file changes',
    'What runs left behind',
  ]);
});

it('groups what agents may do under AI agents', () => {
  __setMockBackendForTests();
  useAppStore.setState({ mcpServers: [], tools: [], adapters: [], profiles: [] });
  render(<AgentRulesSection />);
  const rules = screen.getByRole('region', { name: 'What your AIs may do' });
  expect(
    within(rules)
      .getAllByRole('heading', { level: 3 })
      .map((h) => h.textContent),
  ).toEqual(['Without asking you', 'What they can use', 'Check that they work']);
});

it('places the tab heading and actions together after Settings navigation', () => {
  __setMockBackendForTests();
  useAppStore.setState({ mcpServers: [], tools: [], adapters: [], profiles: [] });
  render(<AppsView />);
  const nav = screen.getByRole('navigation', { name: 'Settings sections' });
  const section = screen.getByRole('heading', { name: 'Apps', level: 2 });
  const action = screen.getByRole('button', { name: '+ Add an app' });
  expect(
    nav.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    section.compareDocumentPosition(action) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

const openList = (): HTMLElement => {
  render(<AppsView />);
  fireEvent.click(screen.getByRole('button', { name: '+ Add an app' }));
  return screen.getByRole('dialog', { name: 'App' });
};
const look = (editor: HTMLElement, value: string): void => {
  fireEvent.change(within(editor).getByLabelText('Search apps'), { target: { value } });
};
const businessTiles = (editor: HTMLElement): string[] =>
  within(within(editor).getByRole('region', { name: 'Business apps with ready actions' }))
    .getAllByRole('button')
    .map((button) => button.querySelector('strong')?.textContent ?? '');

describe('the list of all apps', () => {
  beforeEach(() => {
    __setMockBackendForTests();
    useAppStore.setState({ mcpServers: [], tools: [], adapters: [], profiles: [] });
  });

  it('finds each business app by its name, and never says that there is none', () => {
    const editor = openList();
    // The conversations are no app to connect.
    for (const { name } of BUSINESS_APPS.filter((app) => !isOwnApp(app))) {
      look(editor, name);
      expect(businessTiles(editor), name).toContain(name);
      expect(within(editor).queryByText(/There is no ready/), name).toBeNull();
    }
  });

  it('keeps the business apps of a kind of app', () => {
    const editor = openList();
    fireEvent.click(within(editor).getByRole('radio', { name: 'Business & sales' }));
    expect(businessTiles(editor)).toContain('Odoo');
    expect(businessTiles(editor)).not.toContain('OneDrive');
    fireEvent.click(within(editor).getByRole('radio', { name: 'Work & docs' }));
    expect(businessTiles(editor)).toEqual(
      expect.arrayContaining(['Excel', 'OneDrive', 'SharePoint']),
    );
    expect(businessTiles(editor)).not.toContain('Odoo');
  });

  it('says that an app is in another kind, not that there is none', () => {
    const editor = openList();
    look(editor, 'Odoo');
    fireEvent.click(within(editor).getByRole('radio', { name: 'Local' }));
    expect(within(editor).queryByText(/There is no ready/)).toBeNull();
    expect(
      within(editor).getByText(/Nothing of this kind has these words/),
    ).toBeInTheDocument();
    fireEvent.click(within(editor).getByRole('button', { name: 'Look in all kinds' }));
    expect(businessTiles(editor)).toEqual(['Odoo']);
  });

  it('shows an app of both lists once, with its two ways', () => {
    const editor = openList();
    for (const name of ['HubSpot', 'Stripe', 'Pipedrive']) {
      look(editor, name);
      expect(within(editor).queryByRole('button', { name: `Set up ${name}` })).toBeNull();
      expect(businessTiles(editor)).toContain(name);
      fireEvent.click(
        within(editor).getByRole('button', { name: new RegExp(`^${name}`) }),
      );
      expect(within(editor).getByText('Ready actions, without AI')).toBeInTheDocument();
      expect(within(editor).getByText('Tools for an AI step')).toBeInTheDocument();
      fireEvent.click(within(editor).getByRole('button', { name: 'Back' }));
      // The search is still there.
      expect(within(editor).getByLabelText('Search apps')).toHaveValue(name);
    }
    fireEvent.click(within(editor).getByRole('button', { name: /^Pipedrive/ }));
    fireEvent.click(
      within(editor).getByRole('button', { name: 'Set it up for AI steps' }),
    );
    expect(within(editor).getByLabelText('Name')).toHaveValue('Pipedrive');
  });

  it('shows an app that is connected, and leads from it to a workflow', async () => {
    await getBackend().saveAppConnection({
      app: 'odoo',
      name: 'Shop',
      settings: { address: 'my-company.odoo.com', version: 'new' },
      key: 'made-up-key',
    });
    const editor = openList();
    await waitFor(() => expect(businessTiles(editor)[0]).toBe('Odoo'));
    const tile = within(editor).getByRole('button', { name: /^Odoo/ });
    expect(tile).toHaveTextContent('Connected');
    fireEvent.click(tile);
    expect(await within(editor).findByText(/“Shop” is connected/)).toBeInTheDocument();
    expect(
      within(editor).getByRole('button', { name: 'Connect another one' }),
    ).toBeInTheDocument();
    fireEvent.click(
      within(editor).getByRole('button', { name: 'Use it in a new workflow' }),
    );
    expect(useAppStore.getState().appsOpen).toBe('odoo');
    useAppStore.setState({ appsOpen: null });
  });

  it('says when a product has no ready action, and shows its setup for AI steps', () => {
    const editor = openList();
    look(editor, 'Google Drive');
    expect(
      within(editor).getByText(/There is no ready action for Google Drive/),
    ).toBeInTheDocument();
    expect(
      within(editor).getByRole('button', { name: 'Set up Google Workspace' }),
    ).toBeInTheDocument();
    expect(within(editor).queryByText('OneDrive')).toBeNull();
    look(editor, 'zzzz');
    expect(
      within(editor).getByText(/There is no ready setup for “zzzz”/),
    ).toBeInTheDocument();
  });

  it('opens with the app that Search looked for', () => {
    useAppStore.setState({ pendingAppSearch: 'Google Drive' });
    render(<AppsView />);
    expect(screen.getByLabelText('Search apps')).toHaveValue('Google Drive');
    expect(useAppStore.getState().pendingAppSearch).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    // Later the list opens without it.
    fireEvent.click(screen.getByRole('button', { name: '+ Add an app' }));
    expect(screen.getByLabelText('Search apps')).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    // Search can look for the next one while this page is open.
    act(() => useAppStore.getState().setPendingAppSearch('Trello'));
    expect(screen.getByLabelText('Search apps')).toHaveValue('Trello');
    expect(useAppStore.getState().pendingAppSearch).toBeNull();
  });
});

it('keeps a newer server when a paired device changed it during editing', async () => {
  const backend = __setMockBackendForTests();
  const server = {
    id: 'docs',
    name: 'Docs',
    command: 'uvx',
    args: ['mcp-server-fetch'],
    enabled: true,
  };
  await backend.saveMcpServer(server);
  useAppStore.setState({ mcpServers: [server], tools: [], adapters: [], profiles: [] });
  render(
    <>
      <AppsView />
      <ConfirmHost />
    </>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Local' } });
  await backend.saveMcpServer({ ...server, name: 'Remote' });
  const save = vi.spyOn(backend, 'saveMcpServer');
  fireEvent.click(screen.getByRole('button', { name: 'Save app' }));
  await screen.findByRole('button', { name: 'Replace' });
  fireEvent.click(
    within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }),
  );
  expect(await screen.findByText(/Nothing was saved/)).toBeVisible();
  expect(save).not.toHaveBeenCalled();
});

it('does not save if the app editor closes during the version check', async () => {
  const backend = __setMockBackendForTests();
  const server = {
    id: 'docs',
    name: 'Docs',
    command: 'uvx',
    args: ['mcp-server-fetch'],
    enabled: true,
  };
  await backend.saveMcpServer(server);
  useAppStore.setState({ mcpServers: [server], tools: [], adapters: [], profiles: [] });
  render(<AppsView />);
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Cancelled' } });
  const save = vi.spyOn(backend, 'saveMcpServer');
  let respond: () => void = () => {};
  vi.spyOn(backend, 'listMcpServers').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        respond = () => resolve([server]);
      }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save app' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await act(async () => {
    respond();
    await Promise.resolve();
  });
  expect(save).not.toHaveBeenCalled();
});
