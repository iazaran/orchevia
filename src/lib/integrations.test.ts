import { describe, expect, it } from 'vitest';
import {
  MCP_CATEGORIES,
  MCP_PRESETS,
  matchMcpPreset,
  mcpEnvSnippet,
  mcpSetupUpdate,
  olderMcpSetup,
  presetsInUse,
  validateMcpServer,
} from './integrations';

describe('mcp servers', () => {
  it('rejects blank command', () => {
    expect(
      validateMcpServer({ id: 'a', name: 'A', command: '', args: [], enabled: true }),
    ).not.toHaveLength(0);
  });

  it('words its errors like the core', () => {
    // Rust `McpServerConfig::validate`.
    expect(
      validateMcpServer({
        id: ' ',
        name: '',
        command: '',
        args: ['a\nb'],
        enabled: true,
      }),
    ).toEqual([
      'MCP server id must not be empty.',
      'MCP server name must not be empty.',
      'MCP server command must not be empty.',
      "MCP arg 'a\nb' contains invalid characters.",
    ]);
  });

  it('accepts a valid server', () => {
    expect(
      validateMcpServer({
        id: 'a',
        name: 'A',
        command: 'npx',
        args: ['-y', 'x'],
        enabled: true,
      }),
    ).toHaveLength(0);
  });
});

describe('MCP presets', () => {
  it('are unique, valid servers that keep secrets out of their arguments', () => {
    const ids = MCP_PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const preset of MCP_PRESETS) {
      expect(
        validateMcpServer({
          id: preset.id,
          name: preset.name,
          command: preset.command,
          args: preset.args,
          enabled: true,
        }),
        preset.id,
      ).toEqual([]);
      for (const name of [...preset.env, ...(preset.envOptional ?? [])])
        expect(name, preset.id).toMatch(/^[A-Z][A-Z0-9_]*$/);
      if (preset.placeholder !== undefined)
        expect(preset.args.some((a) => a.includes(preset.placeholder ?? ''))).toBe(true);
      // Only `${NAME}` references: mcp-remote expands them from the shell.
      for (const arg of preset.args)
        expect(arg.replace(/\$\{[A-Z0-9_]+\}/g, ''), preset.id).not.toMatch(
          /(xox[bp]-|ghp_|sk_live|secret_)/,
        );
      // A server that shows its tools only after a sign-in names none.
      if (preset.auth !== 'oauth')
        expect(preset.tools.length, preset.id).toBeGreaterThan(0);
      expect(preset.source).toMatch(/^https:\/\//);
    }
  });

  it('combines Google services in one server and finds presets for saved servers', () => {
    expect(MCP_PRESETS.filter((p) => /Gmail|Google Docs/.test(p.name))).toEqual([]);
    const google = MCP_PRESETS.find((p) => p.id === 'google-workspace');
    expect(google?.args).toEqual([
      'workspace-mcp',
      '--tools',
      'gmail',
      'drive',
      'calendar',
      'docs',
      'sheets',
      '--read-only',
    ]);
    expect(matchMcpPreset({ command: 'uvx', args: ['mcp-atlassian'] })?.id).toBe('jira');
    expect(
      matchMcpPreset({ command: 'npx', args: ['-y', '@sentry/mcp-server@1.2.0'] })?.id,
    ).toBe('sentry');
    expect(
      matchMcpPreset({
        command: 'npx',
        args: ['-y', 'mcp-remote', 'https://mcp.linear.app/mcp/readonly'],
      })?.id,
    ).toBe('linear');
    expect(matchMcpPreset({ command: 'my-server', args: [] })).toBeUndefined();
    expect(
      matchMcpPreset({
        command: 'uvx',
        args: ['fastmcp', 'run', 'https://internal.example/mcp'],
      }),
    ).toBeUndefined();
    expect(
      matchMcpPreset({
        command: 'uvx',
        args: ['fastmcp', 'run', 'https://knowledge-mcp.global.api.aws'],
      })?.id,
    ).toBe('aws-knowledge');
  });

  it('finds a setup again after its placeholder was filled in', () => {
    const remote = (url: string, header: string): string | undefined =>
      matchMcpPreset({
        command: 'npx',
        args: ['-y', 'mcp-remote', url, '--header', header],
      })?.id;
    expect(
      remote(
        'https://n8n.example.com/mcp-server/http',
        'Authorization:Bearer ${N8N_MCP_TOKEN}',
      ),
    ).toBe('n8n');
    expect(
      remote(
        'https://home.example.com/api/mcp',
        'Authorization:Bearer ${HOME_ASSISTANT_TOKEN}',
      ),
    ).toBe('home-assistant');
    expect(
      remote('https://internal.example/api/mcp', 'Authorization:Bearer ${MY_TOKEN}'),
    ).toBeUndefined();
    expect(matchMcpPreset({ command: 'zotero-mcp', args: [] })?.id).toBe('zotero');
    expect(matchMcpPreset({ command: 'my-server', args: [] })).toBeUndefined();
  });

  it('writes export lines with names only', () => {
    const slack = MCP_PRESETS.find((p) => p.id === 'slack');
    if (slack === undefined) throw new Error('fixture');
    expect(mcpEnvSnippet(slack)).toContain('# Set one of these:');
    expect(mcpEnvSnippet(slack)).toContain('export SLACK_MCP_XOXB_TOKEN="…"');
    const windows = mcpEnvSnippet(slack, 'windows');
    expect(windows).toContain('\nsetx SLACK_MCP_XOXB_TOKEN "…"');
    expect(windows).not.toMatch(/export|profile/);
    // An app from the Dock never reads a shell profile.
    const mac = mcpEnvSnippet(slack, 'macos');
    expect(mac).toContain('\nlaunchctl setenv SLACK_MCP_XOXB_TOKEN "…"');
    expect(mac).not.toMatch(/export|profile|zshenv/);
    const fetch = MCP_PRESETS.find((p) => p.id === 'fetch');
    if (fetch === undefined) throw new Error('fixture');
    expect(mcpEnvSnippet(fetch)).toBe('');
  });

  it('recognizes servers saved from the setups earlier versions offered', () => {
    // v0.3.0 called the Jira setup "Jira" and ran Slack's binary directly.
    expect(
      matchMcpPreset({
        command: 'slack-mcp-server',
        args: [
          '--transport',
          'stdio',
          '--enabled-tools',
          'channels_list,conversations_history,conversations_replies',
        ],
      })?.id,
    ).toBe('slack');
    // The v0.3.0 Gmail and Google Docs setups ran another server (gws) with
    // fewer services: Google Workspace is not their update, so they stay the
    // user's own servers.
    expect(
      matchMcpPreset({
        command: 'gws-mcp-server',
        args: ['--read-only', '--services', 'gmail'],
      }),
    ).toBeUndefined();
    const used = presetsInUse([
      { id: 'a', name: 'Jira', command: 'uvx', args: ['mcp-atlassian'], enabled: true },
      { id: 'b', name: 'Mine', command: 'my-server', args: [], enabled: true },
      {
        id: 'c',
        name: 'Work Jira',
        command: 'uvx',
        args: ['mcp-atlassian', '--read-only'],
        enabled: false,
      },
    ]);
    expect([...used.entries()]).toEqual([['jira', ['Jira', 'Work Jira']]]);
  });

  it('updates only what an older setup left unchanged', () => {
    const old = {
      id: 'j',
      name: 'Jira',
      command: 'uvx',
      args: ['mcp-atlassian'],
      enabled: true,
    };
    const update = mcpSetupUpdate(old);
    expect(update?.preset.id).toBe('jira');
    expect(update?.updated).toEqual({
      id: 'j',
      name: 'Jira & Confluence',
      command: 'uvx',
      args: ['mcp-atlassian', '--read-only'],
      enabled: true,
    });
    expect(update?.changes).toEqual([
      { what: 'name', from: 'Jira', to: 'Jira & Confluence' },
      { what: 'command', from: 'uvx mcp-atlassian', to: 'uvx mcp-atlassian --read-only' },
    ]);
    // Renamed by the user: only the arguments are offered.
    expect(mcpSetupUpdate({ ...old, name: 'Work Jira' })?.updated.name).toBe('Work Jira');
    // Changed arguments: only the old name is offered.
    const changed = mcpSetupUpdate({
      ...old,
      args: ['mcp-atlassian', '--enabled-tools', 'x'],
    });
    expect(changed?.updated.args).toEqual(['mcp-atlassian', '--enabled-tools', 'x']);
    expect(changed?.changes).toEqual([
      { what: 'name', from: 'Jira', to: 'Jira & Confluence' },
    ]);
    // Current setups and custom servers need nothing.
    expect(
      mcpSetupUpdate({
        ...old,
        name: 'Jira & Confluence',
        args: ['mcp-atlassian', '--read-only'],
      }),
    ).toBeNull();
    expect(
      mcpSetupUpdate({
        ...old,
        name: 'Work Jira',
        args: ['mcp-atlassian', '--read-only'],
      }),
    ).toBeNull();
    expect(mcpSetupUpdate({ ...old, command: 'my-jira', args: [] })).toBeNull();
  });

  it('offers a setup in every category, including media and design', () => {
    expect(MCP_PRESETS).toHaveLength(144);
    const nuxt = matchMcpPreset({
      command: 'npx',
      args: ['-y', 'mcp-remote', 'https://ui.nuxt.com/mcp'],
    });
    expect(nuxt).toMatchObject({ id: 'nuxt-ui', readOnly: true, auth: 'none' });
    expect(nuxt?.tools).toContainEqual({ name: 'search-components', args: '' });
    for (const id of ['astro-docs', 'svelte', 'deepwiki']) {
      const setup = MCP_PRESETS.find((item) => item.id === id);
      expect(setup).toMatchObject({ auth: 'none', env: [], readOnly: id !== 'svelte' });
      expect(setup?.args).toEqual([
        '-y',
        'mcp-remote',
        expect.stringMatching(/^https:.*\/mcp$/),
      ]);
    }
    for (const category of MCP_CATEGORIES)
      expect(
        MCP_PRESETS.some((p) => p.category === category),
        category,
      ).toBe(true);
    expect(
      MCP_PRESETS.filter((p) => p.category === 'Media & design').map((p) => p.id),
    ).toEqual([
      'hugging-face',
      'canva',
      'replicate',
      'miro',
      'mermaid',
      'youtube-transcript',
      'wix',
      'heygen',
      'whimsical',
      'lucid',
    ]);
    // Everyday work beyond code (v0.6.0): sales, finance, travel and sports.
    expect(
      MCP_PRESETS.filter((p) => p.category === 'Travel & sports').map((p) => p.id),
    ).toEqual(['kiwi', 'airbnb', 'open-meteo', 'strava', 'trivago']);
    expect(MCP_PRESETS.find((p) => p.id === 'klaviyo')?.args.at(-1)).toContain(
      'read-only=true',
    );
    // Any file to Markdown, for agents reading documents of every kind.
    expect(MCP_PRESETS.find((p) => p.id === 'markitdown')).toMatchObject({
      command: 'uvx',
      args: ['markitdown-mcp'],
      auth: 'none',
      readOnly: true,
    });
  });

  it('recognizes each anonymous documentation server by its official endpoint', () => {
    for (const [id, endpoint, tool] of [
      ['microsoft-learn', 'https://learn.microsoft.com/api/mcp', 'microsoft_docs_search'],
      ['openai-docs', 'https://developers.openai.com/mcp', 'search_openai_docs'],
    ] as const) {
      const server = { command: 'npx', args: ['-y', 'mcp-remote', endpoint] };
      const preset = matchMcpPreset(server);
      expect(preset).toMatchObject({
        ...server,
        id,
        readOnly: true,
        auth: 'none',
        env: [],
        category: 'Web & research',
      });
      expect(preset?.tools).toContainEqual({ name: tool, args: 'query' });
    }
  });

  it('recognizes each setup of 1.5.0 by its own address, and tells what it needs', () => {
    for (const [id, server] of [
      ['dropbox', 'https://mcp.dropbox.com/mcp'],
      ['fastmail', 'https://api.fastmail.com/mcp'],
      ['ticktick', 'https://mcp.ticktick.com'],
      ['readwise', 'https://mcp2.readwise.io/mcp'],
      ['tally', 'https://api.tally.so/mcp'],
      ['mailchimp', 'https://mcp.mailchimp.com/mcp'],
      ['bitly', 'https://api-ssl.bitly.com/v4/mcp'],
      ['qonto', 'https://mcp.qonto.com/mcp'],
      ['mollie', 'https://mcp.mollie.com/mcp'],
      ['semrush', 'https://mcp.semrush.com/v2/mcp'],
    ] as const)
      expect(
        matchMcpPreset({ command: 'npx', args: ['-y', 'mcp-remote', server] }),
        id,
      ).toMatchObject({ id, auth: 'oauth', readOnly: false });
    // Dropbox lets only programs that it knows sign in without an own app.
    expect(MCP_PRESETS.find((p) => p.id === 'dropbox')?.env).toEqual([
      'DROPBOX_APP_KEY',
      'DROPBOX_APP_SECRET',
    ]);
    // Cal.com has more tools than a draft reads, so its address asks for a part.
    expect(MCP_PRESETS.find((p) => p.id === 'cal-com')?.args.at(-1)).toContain(
      '?toolsets=',
    );
    // The name of the organization is the person's own; the program is not.
    expect(
      matchMcpPreset({
        command: 'npx',
        args: ['-y', '@azure-devops/mcp', 'contoso', '-d', 'core', 'work-items'],
      })?.id,
    ).toBe('azure-devops');
  });

  it('asks for the only kind of key that Stripe takes', () => {
    const stripe = MCP_PRESETS.find((p) => p.id === 'stripe');
    expect(stripe?.env).toEqual(['STRIPE_AGENT_API_KEY']);
    expect(stripe?.steps.join(' ')).toMatch(/agent API key.*11 January 2027/);
  });

  it('moves a Notion server from the retired local package to the hosted one', () => {
    const old = {
      id: 'n',
      name: 'Notion',
      command: 'npx',
      args: ['-y', '@notionhq/notion-mcp-server'],
      enabled: true,
    };
    const update = mcpSetupUpdate(old);
    expect(update?.preset.id).toBe('notion');
    expect(update?.updated.args).toEqual([
      '-y',
      'mcp-remote',
      'https://mcp.notion.com/mcp',
    ]);
    expect(update?.changes).toEqual([
      {
        what: 'command',
        from: 'npx -y @notionhq/notion-mcp-server',
        to: 'npx -y mcp-remote https://mcp.notion.com/mcp',
      },
    ]);
    // The review says the tools are renamed and what the sign-in reaches.
    expect(update?.note).toMatch(/notion-search.*chosen again/);
    expect(update?.note).toMatch(/every page your Notion account can/);
    // An update with nothing else to say carries no note.
    expect(
      mcpSetupUpdate({ ...old, name: 'Jira', command: 'uvx', args: ['mcp-atlassian'] })
        ?.note,
    ).toBeUndefined();
    // The editor knows the server still runs the old setup.
    expect(olderMcpSetup(old)?.note).toMatch(/notion-search/);
    expect(olderMcpSetup(update?.updated ?? old)).toBeUndefined();
    // A local server the user changed stays theirs.
    expect(
      matchMcpPreset({ command: 'npx', args: ['-y', '@notionhq/notion-mcp-server@2'] }),
    ).toBeUndefined();
  });

  it('keeps every legacy setup unique and pointing at a real preset command', () => {
    const seen = new Set<string>();
    for (const preset of MCP_PRESETS)
      for (const old of preset.legacy ?? []) {
        const key = [old.command, ...old.args].join(' ');
        expect(seen.has(key), key).toBe(false);
        seen.add(key);
        expect(matchMcpPreset(old)?.id).toBe(preset.id);
      }
  });
});

it.each([
  ['rovo', 'https://mcp.atlassian.com/v2/mcp'],
  ['mapbox', 'https://mcp.mapbox.com/mcp'],
  ['digitalocean', 'https://mcp.digitalocean.com/mcp'],
  ['cloudflare', 'https://mcp.cloudflare.com/mcp'],
  ['google-developer', 'https://developerknowledge.googleapis.com/mcp'],
])('recognizes a saved %s setup by its own endpoint', (id, address) => {
  const preset = matchMcpPreset({ command: 'npx', args: ['-y', 'mcp-remote', address] });
  expect(preset?.id).toBe(id);
  expect(preset?.auth).toBe(id === 'google-developer' ? 'env' : 'oauth');
  expect(preset?.readOnly).toBe(id === 'google-developer');
});
