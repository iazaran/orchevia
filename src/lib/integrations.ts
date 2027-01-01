/**
 * Integration types (TypeScript mirror of `orchevia-core` git/github/mcp).
 */
import type { System } from './system';

export interface McpServerConfig {
  id: string;
  name: string;
  command: string;
  args: string[];
  enabled: boolean;
  /** Environment variables filled from saved keys: variable to key name. */
  keys?: Record<string, string>;
}

export const MCP_SETUP_GUIDE =
  'https://github.com/iazaran/orchevia/blob/main/docs/integrations.md#connection-recipes';

export type McpCategory =
  | 'Work & docs'
  | 'Business & sales'
  | 'Travel & sports'
  | 'Media & design'
  | 'Code & tickets'
  | 'Apps & releases'
  | 'Web & research'
  | 'Data & cloud'
  | 'Local';

/**
 * The tools a Ticket step reads a ticket with, whichever its server lists:
 * Jira's and Shortcut's (mirrors Rust `ticket::TICKET_TOOLS`).
 */
export const TICKET_TOOLS = ['jira_get_issue', 'stories-get-by-id'] as const;

export const MCP_CATEGORIES: McpCategory[] = [
  'Work & docs',
  'Business & sales',
  'Travel & sports',
  'Media & design',
  'Code & tickets',
  'Apps & releases',
  'Web & research',
  'Data & cloud',
  'Local',
];

/**
 * A ready-made local (stdio) MCP server. Commands, flags, variables and tool
 * names were checked against each project's README or registry entry between
 * November 2026 and January 2027. Remote-only services run through `mcp-remote`, which keeps
 * OAuth in the browser and expands `${VAR}` header values itself, so no
 * secret is ever stored in Orchevia.
 */
export interface McpPreset {
  id: string;
  name: string;
  category: McpCategory;
  /** What the server gives a workflow, in one line. */
  summary: string;
  command: string;
  args: string[];
  /** Environment variables the server reads; values stay in your shell. */
  env: string[];
  /** Set when any one of `env` is enough (alternative tokens). */
  envAnyOf?: boolean;
  /** Variables that unlock more but are not needed. */
  envOptional?: string[];
  /** How you sign in. */
  auth: 'none' | 'env' | 'oauth' | 'login';
  /** The preset only exposes tools that read. */
  readOnly: boolean;
  /** What must be installed first. */
  needs: string;
  steps: string[];
  /** Example tools for App tool steps, with their main arguments. */
  tools: { name: string; args: string }[];
  /** An argument you must replace before saving. */
  placeholder?: string;
  /** Works with Ticket steps (one of `TICKET_TOOLS`). */
  ticket?: boolean;
  source: string;
  /**
   * How earlier Orchevia versions saved this server (name, command and
   * arguments), so servers made from an older setup are still recognized
   * and can be updated to the current one.
   */
  legacy?: LegacyMcpSetup[];
}

/** A setup as an earlier Orchevia version saved it. */
export interface LegacyMcpSetup {
  name: string;
  command: string;
  args: string[];
  /** What else updating from it changes, shown before the update is saved. */
  note?: string;
}

/**
 * Servers that the companies run themselves, with a sign-in in the browser:
 * id, name, category, what it does, address, website. Addresses come from
 * the official registry or provider documentation. Apart from trivago,
 * discover tools after signing in, with the access that the user grants.
 */
const HOSTED: [string, string, McpCategory, string, string, string][] = [
  [
    'basecamp',
    'Basecamp',
    'Work & docs',
    'Projects, to-dos, cards, messages, documents and schedules.',
    'https://mcp.basecamp.com/mcp',
    'https://basecamp.com',
  ],
  [
    'evernote',
    'Evernote',
    'Work & docs',
    'Search and edit your notes, attachments and tasks.',
    'https://mcp.evernote.com/mcp',
    'https://evernote.com',
  ],
  [
    'fathom',
    'Fathom',
    'Work & docs',
    'What was said and decided in your recorded meetings.',
    'https://api.fathom.ai/mcp',
    'https://fathom.ai',
  ],
  [
    'wave-notes',
    'Wave',
    'Work & docs',
    'Search and quote recordings of calls, meetings and talks.',
    'https://mcp.wave.co',
    'https://wave.co',
  ],
  [
    'jotform',
    'Jotform',
    'Work & docs',
    'Create forms and read their answers.',
    'https://mcp.jotform.com/',
    'https://www.jotform.com',
  ],
  [
    'typeform',
    'Typeform',
    'Work & docs',
    'Build and edit forms, and read and compare their answers.',
    'https://api.typeform.com/mcp',
    'https://www.typeform.com',
  ],
  [
    'pandadoc',
    'PandaDoc',
    'Work & docs',
    'Create, send and follow up documents that need a signature.',
    'https://mcp.pandadoc.com/v1/mcp',
    'https://www.pandadoc.com',
  ],
  [
    'egnyte',
    'Egnyte',
    'Work & docs',
    'Find, read and manage the files of your company.',
    'https://mcp-server.egnyte.com/mcp',
    'https://www.egnyte.com',
  ],
  [
    'ifttt',
    'IFTTT',
    'Work & docs',
    'Run actions and queries of more than 1,000 services and devices.',
    'https://ifttt.com/mcp',
    'https://ifttt.com',
  ],
  [
    'make',
    'Make',
    'Work & docs',
    'Build, run and check your Make scenarios.',
    'https://mcp.make.com/v2',
    'https://www.make.com',
  ],
  [
    'beehiiv',
    'beehiiv',
    'Business & sales',
    'Newsletters: posts, readers and how they did.',
    'https://mcp.beehiiv.com/mcp',
    'https://www.beehiiv.com',
  ],
  [
    'buffer',
    'Buffer',
    'Business & sales',
    'Plan and schedule social media posts, and see how they did.',
    'https://mcp.buffer.com/mcp',
    'https://buffer.com',
  ],
  [
    'ahrefs',
    'Ahrefs',
    'Business & sales',
    'Search rankings, links and keywords of websites.',
    'https://api.ahrefs.com/mcp/mcp',
    'https://ahrefs.com',
  ],
  [
    'close-crm',
    'Close',
    'Business & sales',
    'Leads, calls, emails and the sales pipeline.',
    'https://mcp.close.com/mcp',
    'https://close.com',
  ],
  [
    'lusha',
    'Lusha',
    'Business & sales',
    'Business contacts and signs that a company is buying.',
    'https://mcp.lusha.com/mcp',
    'https://www.lusha.com',
  ],
  [
    'instantly',
    'Instantly',
    'Business & sales',
    'Email campaigns, leads and the replies to them.',
    'https://mcp.instantly.ai',
    'https://instantly.ai',
  ],
  [
    'paypal',
    'PayPal',
    'Business & sales',
    'Invoices, payments, disputes and reports of your PayPal account.',
    'https://mcp.paypal.com/mcp',
    'https://www.paypal.com',
  ],
  [
    'trivago',
    'trivago hotels',
    'Travel & sports',
    'Find hotels in a town or near a place, and compare their prices.',
    'https://mcp.trivago.com/mcp',
    'https://www.trivago.com',
  ],
  [
    'wix',
    'Wix',
    'Media & design',
    'Your Wix website: content, shop, bookings and design.',
    'https://mcp.wix.com/mcp',
    'https://www.wix.com',
  ],
  [
    'heygen',
    'HeyGen video',
    'Media & design',
    'Create and edit a video by describing it.',
    'https://mcp.heygen.com/mcp/hyperframes/',
    'https://www.heygen.com',
  ],
  [
    'whimsical',
    'Whimsical',
    'Media & design',
    'Flowcharts, mind maps, wireframes and documents.',
    'https://mcp.whimsical.com/mcp',
    'https://whimsical.com',
  ],
  [
    'lucid',
    'Lucid',
    'Media & design',
    'Create, find and explain diagrams in Lucidchart and Lucidspark.',
    'https://mcp.lucid.app/mcp',
    'https://lucid.co',
  ],
  [
    'scite',
    'scite',
    'Web & research',
    'Scientific papers, and whether later ones support or contradict them.',
    'https://api.scite.ai/mcp',
    'https://scite.ai',
  ],
  [
    'resend',
    'Resend',
    'Data & cloud',
    'Send emails, and manage contacts, broadcasts and domains.',
    'https://mcp.resend.com/mcp',
    'https://resend.com',
  ],
  [
    'sanity',
    'Sanity',
    'Data & cloud',
    'Read and change the content of your Sanity projects.',
    'https://mcp.sanity.io',
    'https://www.sanity.io',
  ],
  [
    'amplitude',
    'Amplitude',
    'Data & cloud',
    'What people do in your product: charts, cohorts and tests.',
    'https://mcp.amplitude.com/mcp',
    'https://amplitude.com',
  ],
  [
    'newrelic',
    'New Relic',
    'Data & cloud',
    'Ask about metrics, logs and errors of your systems.',
    'https://mcp.newrelic.com/mcp',
    'https://newrelic.com',
  ],
  [
    'honeycomb',
    'Honeycomb',
    'Data & cloud',
    'Traces, events and service levels of your systems.',
    'https://mcp.honeycomb.io/mcp',
    'https://www.honeycomb.io',
  ],
  [
    'prisma',
    'Prisma',
    'Data & cloud',
    'Create and manage Prisma Postgres databases.',
    'https://mcp.prisma.io/mcp',
    'https://www.prisma.io',
  ],
  [
    'mintlify',
    'Mintlify',
    'Code & tickets',
    'Edit and publish your Mintlify documentation.',
    'https://mcp.mintlify.com',
    'https://www.mintlify.com',
  ],
  [
    'rovo',
    'Atlassian Rovo',
    'Code & tickets',
    'Work with Jira, Confluence and Bitbucket Cloud through your Atlassian account.',
    'https://mcp.atlassian.com/v2/mcp',
    'https://support.atlassian.com/bitbucket-cloud/docs/connect-your-ai-coding-tools-to-bitbucket-cloud/',
  ],
  [
    'mapbox',
    'Mapbox',
    'Web & research',
    'Find places, get directions and estimate travel times.',
    'https://mcp.mapbox.com/mcp',
    'https://docs.mapbox.com/location-ai/mcp-servers/mcp-server/',
  ],
  [
    'digitalocean',
    'DigitalOcean',
    'Data & cloud',
    'Inspect and manage cloud resources, including apps and databases.',
    'https://mcp.digitalocean.com/mcp',
    'https://docs.digitalocean.com/reference/mcp/configure-mcp/',
  ],
  [
    'cloudflare',
    'Cloudflare API',
    'Data & cloud',
    'Look up and change Cloudflare resources within the permissions you grant.',
    'https://mcp.cloudflare.com/mcp',
    'https://github.com/cloudflare/mcp',
  ],
];

const hosted = HOSTED.map(([id, name, category, summary, address, source]): McpPreset => {
  const open = id === 'trivago';
  return {
    id,
    name,
    category,
    summary,
    command: 'npx',
    args: ['-y', 'mcp-remote', address],
    env: [],
    auth: open ? 'none' : 'oauth',
    readOnly: open,
    needs: 'Node.js',
    steps: open
      ? ['Nothing to sign in to.']
      : [
          `The first connection opens the ${name} sign-in in your browser. You decide there what it may use, and you can end it in your ${name} account.`,
        ],
    tools: open
      ? [{ name: 'trivago-accommodation-search', args: 'query, arrival, departure' }]
      : [],
    source,
  };
});

export const MCP_PRESETS: McpPreset[] = [
  {
    id: 'google-workspace',
    name: 'Google Workspace',
    category: 'Work & docs',
    summary: 'Gmail, Drive, Docs, Calendar and Sheets in one read-only server.',
    command: 'uvx',
    args: [
      'workspace-mcp',
      '--tools',
      'gmail',
      'drive',
      'calendar',
      'docs',
      'sheets',
      '--read-only',
    ],
    env: ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'USER_GOOGLE_EMAIL'],
    auth: 'oauth',
    readOnly: true,
    needs: 'uv, and a Google Cloud OAuth client (Desktop app)',
    steps: [
      'In Google Cloud, create an OAuth client of type Desktop app and enable the Gmail, Drive, Docs, Calendar and Sheets APIs.',
      'Export the client ID, client secret and your Google address in your shell profile, then restart Orchevia.',
      'The first tool call opens Google sign-in in your browser. --read-only asks only for read scopes.',
      'Remove services from --tools to share less. Using the gws CLI instead? Use npx -y gws-mcp-server --read-only --services docs,drive,gmail.',
    ],
    tools: [
      { name: 'search_gmail_messages', args: 'query, user_google_email' },
      { name: 'get_doc_content', args: 'document_id, user_google_email' },
      { name: 'search_drive_files', args: 'query, user_google_email' },
      { name: 'get_events', args: 'user_google_email' },
    ],
    source: 'https://github.com/taylorwilsdon/google_workspace_mcp',
  },
  {
    id: 'microsoft-365',
    name: 'Microsoft 365',
    category: 'Work & docs',
    summary: 'Outlook mail, Calendar, OneDrive and Teams, read-only.',
    command: 'npx',
    args: ['-y', '@softeria/ms-365-mcp-server', '--read-only'],
    env: [],
    auth: 'login',
    readOnly: true,
    needs: 'Node.js 20+',
    steps: [
      'Sign in once in a terminal: npx -y @softeria/ms-365-mcp-server --login (device code).',
      'Add --org-mode for Teams and SharePoint in a work or school account.',
      'This is a community server. Microsoft’s own Work IQ server needs a Microsoft 365 Copilot license.',
    ],
    tools: [
      { name: 'list-mail-messages', args: 'none' },
      { name: 'get-mail-message', args: 'messageId' },
      { name: 'list-calendar-events', args: 'none' },
    ],
    source: 'https://github.com/Softeria/ms-365-mcp-server',
  },
  {
    id: 'slack',
    name: 'Slack',
    category: 'Work & docs',
    summary: 'Read channel history, threads and the channel list.',
    command: 'npx',
    args: [
      '-y',
      'slack-mcp-server@latest',
      '--transport',
      'stdio',
      '--enabled-tools',
      'conversations_history,conversations_replies,channels_list',
    ],
    env: ['SLACK_MCP_XOXP_TOKEN', 'SLACK_MCP_XOXB_TOKEN'],
    envAnyOf: true,
    auth: 'env',
    readOnly: true,
    needs: 'Node.js',
    steps: [
      'Create a Slack app approved for your workspace and copy a user token (xoxp) or bot token (xoxb). A bot only sees channels it was invited to.',
      'Export one token in your shell profile and restart Orchevia.',
      '--enabled-tools keeps the server read-only.',
    ],
    tools: [
      { name: 'conversations_history', args: 'channel_id, limit (e.g. "1d")' },
      { name: 'conversations_replies', args: 'channel_id, thread_ts' },
      { name: 'channels_list', args: 'channel_types' },
    ],
    source: 'https://github.com/korotovsky/slack-mcp-server',
    legacy: [
      {
        name: 'Slack',
        command: 'slack-mcp-server',
        args: [
          '--transport',
          'stdio',
          '--enabled-tools',
          'channels_list,conversations_history,conversations_replies',
        ],
      },
    ],
  },
  {
    id: 'notion',
    name: 'Notion',
    category: 'Work & docs',
    summary: 'Search pages and databases, read them, and create or update pages.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.notion.com/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: [
      'The first connection opens Notion sign-in in your browser. The server can then reach every page your Notion account can in the workspace you connect, not only pages shared with an integration.',
      'This is Notion’s hosted server. Its local server (@notionhq/notion-mcp-server with NOTION_TOKEN) is no longer maintained.',
    ],
    tools: [
      { name: 'notion-search', args: 'query' },
      { name: 'notion-fetch', args: 'id' },
      { name: 'notion-create-pages', args: 'pages' },
    ],
    source: 'https://developers.notion.com/guides/mcp/overview',
    // Until v0.5.2 the setup ran Notion's local server with NOTION_TOKEN.
    legacy: [
      {
        name: 'Notion',
        command: 'npx',
        args: ['-y', '@notionhq/notion-mcp-server'],
        note: 'The hosted server names its tools differently (notion-search, notion-fetch), so App tool steps that call API-post-search or another API-… tool need their tool chosen again. Its sign-in can reach every page your Notion account can in the workspace you connect, not only the pages shared with your integration.',
      },
    ],
  },
  {
    id: 'markitdown',
    name: 'MarkItDown',
    category: 'Work & docs',
    summary:
      'Turn PDF, Word, PowerPoint, Excel, HTML, images and audio into Markdown an agent can read.',
    command: 'uvx',
    args: ['markitdown-mcp'],
    env: [],
    auth: 'none',
    readOnly: true,
    needs: 'uv',
    steps: [
      'Nothing to sign in to. Pass a file as a file:/// URI, e.g. file:///home/me/report.pdf.',
    ],
    tools: [{ name: 'convert_to_markdown', args: 'uri' }],
    source: 'https://github.com/microsoft/markitdown/tree/main/packages/markitdown-mcp',
  },
  {
    id: 'pandoc',
    name: 'Pandoc converter',
    category: 'Work & docs',
    summary: 'Convert between Markdown, HTML, Word, OpenDocument, EPUB, LaTeX and PDF.',
    command: 'uvx',
    args: ['mcp-pandoc'],
    env: [],
    auth: 'none',
    readOnly: false,
    needs: 'uv and pandoc; TeX Live (xelatex) for PDF',
    steps: [
      'Install pandoc (apt install pandoc, brew install pandoc, winget install --id JohnMacFarlane.Pandoc).',
      'For PDF output also install TeX Live with xelatex.',
    ],
    tools: [
      {
        name: 'convert-contents',
        args: 'contents or input_file, output_format, output_file',
      },
    ],
    source: 'https://github.com/vivekVells/mcp-pandoc',
  },
  {
    id: 'todoist',
    name: 'Todoist',
    category: 'Work & docs',
    summary: 'Find, add, reschedule and complete tasks and projects.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://ai.todoist.net/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: ['The first connection opens Todoist sign-in in your browser.'],
    tools: [
      { name: 'find-tasks', args: 'searchText, projectId' },
      { name: 'find-tasks-by-date', args: 'startDate, daysCount' },
      { name: 'add-tasks', args: 'tasks' },
    ],
    source: 'https://github.com/todoist/todoist-mcp',
  },
  {
    id: 'monday',
    name: 'monday.com',
    category: 'Work & docs',
    summary: 'Read and update boards, items and updates.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.monday.com/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: ['The first connection opens monday.com sign-in in your browser.'],
    tools: [
      { name: 'get_board_schema', args: '' },
      { name: 'get_board_items_by_name', args: '' },
      { name: 'create_update', args: '' },
    ],
    source: 'https://github.com/mondaycom/mcp',
  },
  {
    id: 'zapier',
    name: 'Zapier',
    category: 'Work & docs',
    summary: 'Reach thousands of apps through the actions you enable in Zapier.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.zapier.com/api/v1/connect'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: [
      'The first connection opens Zapier sign-in in your browser.',
      'Enable the actions you want in Zapier; they become this server’s tools.',
    ],
    tools: [
      { name: 'discover_zapier_actions', args: '' },
      { name: 'enable_zapier_action', args: '' },
    ],
    source: 'https://docs.zapier.com/mcp/get-started/quickstart',
  },
  {
    id: 'airtable',
    name: 'Airtable',
    category: 'Work & docs',
    summary: 'Search bases, read tables and records, and add or update records.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.airtable.com/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: [
      'The first connection opens Airtable sign-in in your browser; choose the bases it may use.',
      'For reading only, sign in with an account that can only read those bases.',
    ],
    tools: [
      { name: 'search_bases', args: 'query' },
      { name: 'list_tables_for_base', args: 'baseId' },
      { name: 'list_records_for_table', args: 'baseId, tableId' },
      { name: 'create_records_for_table', args: 'baseId, tableId, records' },
    ],
    source: 'https://airtable.com/developers/agents/mcp/getting-started',
  },
  {
    id: 'intercom',
    name: 'Intercom',
    category: 'Work & docs',
    summary:
      'Search conversations and contacts, and add internal notes (never customer replies).',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.intercom.com/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: [
      'The first connection opens Intercom sign-in in your browser.',
      'EU workspaces: change the address to https://mcp.eu.intercom.com/mcp. Australian workspaces are not supported.',
    ],
    tools: [
      { name: 'search_conversations', args: 'query' },
      { name: 'get_conversation', args: 'id' },
      { name: 'search_contacts', args: 'query' },
      { name: 'add_internal_note', args: 'conversation_id, body' },
    ],
    source: 'https://developers.intercom.com/docs/guides/mcp',
  },
  {
    id: 'hugging-face',
    name: 'Hugging Face',
    category: 'Media & design',
    summary:
      'Search models, datasets and papers, and run Spaces such as FLUX image generation.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://huggingface.co/mcp?login'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: [
      'The first connection opens Hugging Face sign-in in your browser.',
      'To run Spaces such as image generators, turn on Dynamic Spaces at huggingface.co/settings/mcp.',
    ],
    tools: [
      { name: 'dynamic_space', args: 'operation, space_name, parameters' },
      { name: 'hub_repo_details', args: '' },
    ],
    source: 'https://github.com/huggingface/hf-mcp-server',
  },
  {
    id: 'canva',
    name: 'Canva',
    category: 'Media & design',
    summary: 'Generate, find, edit and export Canva designs as PDF, PNG, PPTX or MP4.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.canva.com/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js 22.16+',
    steps: [
      'The first connection opens Canva sign-in in your browser. Works on every Canva plan.',
      'On a team plan an admin may need to allow the AI connector.',
    ],
    tools: [
      { name: 'generate-design', args: '' },
      { name: 'search-designs', args: '' },
      { name: 'export-design', args: '' },
    ],
    source: 'https://www.canva.dev/docs/apps/mcp/tools/',
  },
  {
    id: 'replicate',
    name: 'Replicate',
    category: 'Media & design',
    summary: 'Find and run image, video and audio models. Runs are billed by Replicate.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.replicate.com/sse'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: [
      'Create a Replicate API token, then paste it on the sign-in page that opens in your browser; it stays with mcp-remote, never in Orchevia.',
    ],
    tools: [
      { name: 'search_models', args: '' },
      { name: 'create_predictions', args: '' },
    ],
    source: 'https://mcp.replicate.com/',
  },
  {
    id: 'miro',
    name: 'Miro',
    category: 'Media & design',
    summary: 'Read boards, search their content and draw new diagrams on a board.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.miro.com/'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: [
      'The first connection opens Miro sign-in in your browser; pick the team it may use.',
      'On Enterprise plans an admin must turn on the Miro MCP server first.',
    ],
    tools: [
      { name: 'content_search', args: 'query' },
      { name: 'board_show', args: 'board_id' },
      { name: 'canvas_read_as_svg', args: 'board_id' },
      { name: 'canvas_create_from_svg', args: 'board_id, svg' },
    ],
    source: 'https://developers.miro.com/docs/mcp-intro',
  },
  {
    id: 'mermaid',
    name: 'Mermaid Chart',
    category: 'Media & design',
    summary:
      'Check and render Mermaid diagrams, and save them to your Mermaid Chart account.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.mermaid.ai/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js; a free Mermaid Chart account',
    steps: ['The first connection opens Mermaid Chart sign-in in your browser.'],
    tools: [
      { name: 'validate_and_render_mermaid_diagram', args: 'diagram' },
      { name: 'create_mermaid_chart_diagram', args: 'title, code' },
    ],
    source: 'https://mermaid.ai/docs/ai/mcp-server',
  },
  {
    id: 'jira',
    name: 'Jira & Confluence',
    category: 'Code & tickets',
    summary: 'Load tickets for Ticket steps, search issues and Confluence pages.',
    command: 'uvx',
    args: ['mcp-atlassian', '--read-only'],
    env: ['JIRA_URL', 'JIRA_USERNAME', 'JIRA_API_TOKEN'],
    envOptional: [
      'JIRA_PERSONAL_TOKEN',
      'CONFLUENCE_URL',
      'CONFLUENCE_USERNAME',
      'CONFLUENCE_API_TOKEN',
    ],
    auth: 'env',
    readOnly: true,
    needs: 'uv',
    steps: [
      'Jira Cloud: export JIRA_URL, JIRA_USERNAME and JIRA_API_TOKEN. Server or Data Center: JIRA_URL and JIRA_PERSONAL_TOKEN instead of the username and token.',
      'Add the CONFLUENCE_ variables to search Confluence too.',
      'Ticket steps call jira_get_issue on this server.',
    ],
    tools: [
      { name: 'jira_get_issue', args: 'issue_key' },
      { name: 'jira_search', args: 'jql' },
      { name: 'confluence_search', args: 'query' },
    ],
    ticket: true,
    source: 'https://github.com/sooperset/mcp-atlassian',
    // Up to v0.3.0 this setup was called "Jira" and had no --read-only.
    legacy: [{ name: 'Jira', command: 'uvx', args: ['mcp-atlassian'] }],
  },
  {
    id: 'deepwiki',
    name: 'DeepWiki',
    category: 'Code & tickets',
    summary: 'Read documentation and ask questions about public GitHub repositories.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.deepwiki.com/mcp'],
    env: [],
    auth: 'none',
    readOnly: true,
    needs: 'Node.js',
    steps: ['Send only public repository names and questions to DeepWiki.'],
    tools: [
      {
        name: 'read_wiki_structure',
        args: 'repoName',
      },
      {
        name: 'read_wiki_contents',
        args: 'repoName',
      },
      {
        name: 'ask_wiki_question',
        args: 'repoName, question',
      },
    ],
    source: 'https://docs.devin.ai/work-with-devin/deepwiki-mcp',
  },
  {
    id: 'nuxt-ui',
    name: 'Nuxt UI',
    category: 'Code & tickets',
    summary: 'Find Nuxt UI components, examples and documentation.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://ui.nuxt.com/mcp'],
    env: [],
    auth: 'none',
    readOnly: true,
    needs: 'Node.js',
    steps: ['Nuxt UI receives your search terms. Keep private code out of searches.'],
    tools: [
      { name: 'search-components', args: '' },
      { name: 'search-documentation', args: '' },
      { name: 'list-examples', args: '' },
    ],
    source: 'https://ui.nuxt.com/docs/getting-started/ai/mcp',
  },
  {
    id: 'astro-docs',
    name: 'Astro Docs',
    category: 'Code & tickets',
    summary: 'Search the Astro documentation.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.docs.astro.build/mcp'],
    env: [],
    auth: 'none',
    readOnly: true,
    needs: 'Node.js',
    steps: ['Your search goes to Astro Docs and its search provider.'],
    tools: [
      {
        name: 'search_astro_docs',
        args: 'query',
      },
    ],
    source: 'https://docs.astro.build/en/guides/build-with-ai/',
  },
  {
    id: 'svelte',
    name: 'Svelte',
    category: 'Code & tickets',
    summary: 'Read Svelte and SvelteKit documentation or check a component.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.svelte.dev/mcp'],
    env: [],
    auth: 'none',
    readOnly: false,
    needs: 'Node.js',
    steps: [
      'Svelte can also check code and make playground links. Send only code you may share.',
    ],
    tools: [
      {
        name: 'list-sections',
        args: '',
      },
      {
        name: 'get-documentation',
        args: 'section',
      },
    ],
    source: 'https://svelte.dev/docs/ai/remote-setup',
  },
  {
    id: 'github',
    name: 'GitHub',
    category: 'Code & tickets',
    summary: 'Read repositories, issues and pull requests through GitHub’s server.',
    command: 'docker',
    args: [
      'run',
      '-i',
      '--rm',
      '-e',
      'GITHUB_PERSONAL_ACCESS_TOKEN',
      'ghcr.io/github/github-mcp-server',
      'stdio',
      '--read-only',
      '--toolsets',
      'repos,issues,pull_requests',
    ],
    env: ['GITHUB_PERSONAL_ACCESS_TOKEN'],
    auth: 'env',
    readOnly: true,
    needs: 'Docker (or the github-mcp-server binary)',
    steps: [
      'Create a fine-grained personal access token with read access to the repositories you need.',
      'Export GITHUB_PERSONAL_ACCESS_TOKEN and restart Orchevia. Docker passes the variable through by name only.',
      'Without Docker, download github-mcp-server from its releases and use: github-mcp-server stdio --read-only --toolsets repos,issues,pull_requests.',
    ],
    tools: [
      { name: 'issue_read', args: 'method, owner, repo, issue_number' },
      { name: 'pull_request_read', args: 'method, owner, repo, pullNumber' },
      { name: 'get_file_contents', args: 'owner, repo, path' },
      { name: 'search_code', args: 'query' },
    ],
    source: 'https://github.com/github/github-mcp-server',
  },
  {
    id: 'gitlab',
    name: 'GitLab',
    category: 'Code & tickets',
    summary: 'Merge requests, pipelines and files from GitLab’s own server.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://gitlab.com/api/v4/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js 20+',
    steps: [
      'The first connection opens GitLab sign-in in your browser; mcp-remote keeps the token in ~/.mcp-auth.',
      'Self-managed GitLab: replace gitlab.com with your instance.',
    ],
    tools: [
      { name: 'get_merge_request', args: 'url' },
      { name: 'get_pipeline', args: 'id, pipeline_id' },
      { name: 'get_repository_file', args: 'url' },
    ],
    source: 'https://docs.gitlab.com/user/model_context_protocol/mcp_server/',
  },
  {
    id: 'linear',
    name: 'Linear',
    category: 'Code & tickets',
    summary: 'Read issues, projects and teams.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.linear.app/mcp/readonly'],
    env: [],
    auth: 'oauth',
    readOnly: true,
    needs: 'Node.js',
    steps: [
      'The first connection opens Linear sign-in in your browser.',
      'Use https://mcp.linear.app/mcp instead of /readonly to allow changes.',
    ],
    tools: [
      { name: 'get_issue', args: 'id' },
      { name: 'list_issues', args: 'filters' },
    ],
    source: 'https://linear.app/docs/mcp',
  },
  {
    id: 'shortcut',
    name: 'Shortcut',
    category: 'Code & tickets',
    summary:
      'Load stories for Ticket steps; search, create and update stories, epics and docs.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.shortcut.com/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: [
      'The first connection opens Shortcut sign-in in your browser; run Check once to sign in before a run needs it.',
      'Ticket steps call stories-get-by-id on this server: give them a story number, sc-123 or a story link.',
      'Shortcut grants what your account can do. App tool steps can also comment (stories-create-comment) or move a story (stories-update).',
    ],
    tools: [
      { name: 'stories-get-by-id', args: 'storyPublicId' },
      { name: 'stories-search', args: 'filters' },
      { name: 'stories-create-comment', args: 'storyPublicId, text' },
    ],
    ticket: true,
    source: 'https://www.shortcut.com/help/integrations/mcp-server',
  },
  {
    id: 'sentry',
    name: 'Sentry',
    category: 'Code & tickets',
    summary: 'Search errors and read issue details for bug-fix workflows.',
    command: 'npx',
    args: ['-y', '@sentry/mcp-server@latest', '--skills=inspect'],
    env: ['SENTRY_AUTH_TOKEN'],
    envOptional: ['SENTRY_HOST'],
    auth: 'env',
    readOnly: true,
    needs: 'Node.js 22.15+',
    steps: [
      'Create a Sentry user auth token with read scopes and export SENTRY_AUTH_TOKEN.',
      'Self-hosted Sentry: also export SENTRY_HOST.',
      '--skills=inspect keeps it to reading issues and events.',
    ],
    tools: [
      { name: 'search_issues', args: 'organizationSlug, query' },
      { name: 'get_issue_details', args: 'issueUrl' },
    ],
    source: 'https://github.com/getsentry/toolkit',
  },
  {
    id: 'fetch',
    name: 'Fetch web pages',
    category: 'Web & research',
    summary: 'Download a web page as Markdown. No account needed.',
    command: 'uvx',
    args: ['mcp-server-fetch'],
    env: [],
    auth: 'none',
    readOnly: true,
    needs: 'uv',
    steps: [
      'Nothing to sign in to. Private and cloud metadata addresses are refused by default.',
    ],
    tools: [{ name: 'fetch', args: 'url (max_length optional)' }],
    source: 'https://github.com/modelcontextprotocol/servers/tree/main/src/fetch',
  },
  {
    id: 'aws-knowledge',
    name: 'AWS Knowledge',
    category: 'Web & research',
    summary: 'Search and read current AWS documentation. No AWS account needed.',
    command: 'uvx',
    args: ['fastmcp', 'run', 'https://knowledge-mcp.global.api.aws'],
    env: [],
    auth: 'none',
    readOnly: true,
    needs: 'uv',
    steps: ['Nothing to sign in to: this is AWS’s public documentation server.'],
    tools: [
      { name: 'aws___search_documentation', args: 'search_phrase' },
      { name: 'aws___read_documentation', args: 'requests' },
      { name: 'aws___list_regions', args: 'none' },
    ],
    source: 'https://github.com/awslabs/mcp/tree/main/src/aws-knowledge-mcp-server',
  },
  {
    id: 'context7',
    name: 'Context7',
    category: 'Web & research',
    summary: 'Up-to-date library and framework documentation for coding steps.',
    command: 'npx',
    args: ['-y', '@upstash/context7-mcp'],
    env: [],
    envOptional: ['CONTEXT7_API_KEY'],
    auth: 'none',
    readOnly: true,
    needs: 'Node.js 20+',
    steps: ['Works without an account. Export CONTEXT7_API_KEY for higher rate limits.'],
    tools: [
      { name: 'resolve-library-id', args: 'query, libraryName' },
      { name: 'query-docs', args: 'libraryId, query' },
    ],
    source: 'https://github.com/upstash/context7',
  },
  {
    id: 'brave-search',
    name: 'Brave Search',
    category: 'Web & research',
    summary: 'Web and news search results for research steps.',
    command: 'npx',
    args: ['-y', '@brave/brave-search-mcp-server', '--transport', 'stdio'],
    env: ['BRAVE_API_KEY'],
    auth: 'env',
    readOnly: true,
    needs: 'Node.js',
    steps: ['Get a Brave Search API key and export BRAVE_API_KEY.'],
    tools: [
      { name: 'brave_web_search', args: 'query' },
      { name: 'brave_llm_context', args: 'query' },
    ],
    source: 'https://github.com/brave/brave-search-mcp-server',
  },
  {
    id: 'exa',
    name: 'Exa search',
    category: 'Web & research',
    summary: 'Web search with clean page text. Works without an account.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.exa.ai/mcp'],
    env: [],
    envOptional: ['EXA_API_KEY'],
    auth: 'none',
    readOnly: true,
    needs: 'Node.js',
    steps: [
      'Works as is, with rate limits.',
      'For higher limits, export EXA_API_KEY and add two argument lines after the URL: --header, then x-api-key:${EXA_API_KEY}',
    ],
    tools: [
      { name: 'web_search_exa', args: 'query, numResults' },
      { name: 'web_fetch_exa', args: 'urls' },
    ],
    source: 'https://github.com/exa-labs/exa-mcp-server',
  },
  {
    id: 'firecrawl',
    name: 'Firecrawl',
    category: 'Web & research',
    summary: 'Scrape, search, map and crawl websites into Markdown.',
    command: 'npx',
    args: ['-y', 'firecrawl-mcp'],
    env: ['FIRECRAWL_API_KEY'],
    auth: 'env',
    readOnly: true,
    needs: 'Node.js',
    steps: ['Create a key at firecrawl.dev and export FIRECRAWL_API_KEY.'],
    tools: [
      { name: 'firecrawl_scrape', args: 'url, formats' },
      { name: 'firecrawl_search', args: 'query, limit' },
      { name: 'firecrawl_map', args: 'url' },
    ],
    source: 'https://github.com/firecrawl/firecrawl-mcp-server',
  },
  {
    id: 'tavily',
    name: 'Tavily',
    category: 'Web & research',
    summary: 'Search the web, extract pages and crawl sites for research steps.',
    command: 'npx',
    args: ['-y', 'tavily-mcp@latest'],
    env: ['TAVILY_API_KEY'],
    auth: 'env',
    readOnly: true,
    needs: 'Node.js 20+',
    steps: ['Get a free key at tavily.com and export TAVILY_API_KEY.'],
    tools: [
      { name: 'tavily_search', args: 'query' },
      { name: 'tavily_extract', args: 'urls' },
      { name: 'tavily_crawl', args: 'url' },
    ],
    source: 'https://github.com/tavily-ai/tavily-mcp',
  },
  {
    id: 'perplexity',
    name: 'Perplexity',
    category: 'Web & research',
    summary: 'Web search and answers with sources, including deep research.',
    command: 'npx',
    args: ['-y', '@perplexity-ai/mcp-server'],
    env: ['PERPLEXITY_API_KEY'],
    auth: 'env',
    readOnly: true,
    needs: 'Node.js 18+; a Perplexity API key (paid usage)',
    steps: [
      'Create an API key in your Perplexity API settings and export PERPLEXITY_API_KEY.',
    ],
    tools: [
      { name: 'perplexity_search', args: 'query' },
      { name: 'perplexity_ask', args: 'messages' },
      { name: 'perplexity_research', args: 'messages' },
    ],
    source: 'https://github.com/perplexityai/modelcontextprotocol',
  },
  {
    id: 'arxiv',
    name: 'arXiv papers',
    category: 'Web & research',
    summary: 'Search arXiv, read papers as Markdown and export citations.',
    command: 'uvx',
    args: ['arxiv-mcp-server'],
    env: [],
    auth: 'none',
    readOnly: true,
    needs: 'uv',
    steps: ['Nothing to sign in to. Papers it downloads stay in ~/.arxiv-mcp-server.'],
    tools: [
      { name: 'search_papers', args: 'query, categories' },
      { name: 'download_paper', args: 'paper_id' },
      { name: 'read_paper', args: 'paper_id' },
    ],
    source: 'https://github.com/blazickjp/arxiv-mcp-server',
  },
  {
    id: 'wikipedia',
    name: 'Wikipedia',
    category: 'Web & research',
    summary: 'Search and read Wikipedia articles and summaries.',
    command: 'uvx',
    args: ['wikipedia-mcp'],
    env: [],
    auth: 'none',
    readOnly: true,
    needs: 'uv',
    steps: [
      'Nothing to sign in to. Add --language de (or another code) for that Wikipedia.',
    ],
    tools: [
      { name: 'search_wikipedia', args: 'query, limit' },
      { name: 'get_article', args: 'title' },
      { name: 'get_summary', args: 'title' },
    ],
    source: 'https://github.com/rudra-ravi/wikipedia-mcp',
  },
  {
    id: 'google-maps',
    name: 'Google Maps',
    category: 'Web & research',
    summary: 'Places, routes and weather from Google Maps.',
    command: 'npx',
    args: [
      '-y',
      'mcp-remote',
      'https://mapstools.googleapis.com/mcp',
      '--header',
      'X-Goog-Api-Key: ${GOOGLE_MAPS_API_KEY}',
    ],
    env: ['GOOGLE_MAPS_API_KEY'],
    auth: 'env',
    readOnly: true,
    needs: 'Node.js; a Google Cloud project with billing',
    steps: [
      'Enable the Maps Grounding Lite API in a Google Cloud project with billing.',
      'Create an API key and export GOOGLE_MAPS_API_KEY.',
    ],
    tools: [
      { name: 'search_places', args: 'text_query' },
      { name: 'compute_routes', args: 'origin, destination, travel_mode' },
      { name: 'lookup_weather', args: 'capabilities, location' },
    ],
    source:
      'https://developers.google.com/maps/ai/maps-experience-agent-tools/reference/mcp',
  },
  {
    id: 'cloudflare-docs',
    name: 'Cloudflare Docs',
    category: 'Web & research',
    summary: 'Search Cloudflare’s developer documentation. No account needed.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://docs.mcp.cloudflare.com/mcp'],
    env: [],
    auth: 'none',
    readOnly: true,
    needs: 'Node.js',
    steps: ['Nothing to sign in to.'],
    tools: [{ name: 'search_cloudflare_documentation', args: 'query' }],
    source: 'https://github.com/cloudflare/mcp-server-cloudflare',
  },
  {
    id: 'playwright',
    name: 'Playwright browser',
    category: 'Web & research',
    summary: 'Open pages in a headless browser and read their content.',
    command: 'npx',
    args: ['-y', '@playwright/mcp@latest', '--headless', '--isolated'],
    env: [],
    auth: 'none',
    readOnly: false,
    needs: 'Node.js 20+',
    steps: [
      'The first run downloads a browser. --isolated keeps no cookies between runs.',
    ],
    tools: [
      { name: 'browser_navigate', args: 'url' },
      { name: 'browser_snapshot', args: 'none' },
    ],
    source: 'https://github.com/microsoft/playwright-mcp',
  },
  {
    id: 'supabase',
    name: 'Supabase',
    category: 'Data & cloud',
    summary: 'List tables and run read-only SQL on one project.',
    command: 'npx',
    args: [
      '-y',
      '@supabase/mcp-server-supabase@latest',
      '--read-only',
      '--project-ref=YOUR_PROJECT_REF',
    ],
    env: ['SUPABASE_ACCESS_TOKEN'],
    auth: 'env',
    readOnly: true,
    needs: 'Node.js',
    placeholder: 'YOUR_PROJECT_REF',
    steps: [
      'Create a Supabase personal access token and export SUPABASE_ACCESS_TOKEN.',
      'Replace YOUR_PROJECT_REF with the project reference from its settings.',
    ],
    tools: [
      { name: 'list_tables', args: 'schemas (optional)' },
      { name: 'execute_sql', args: 'query' },
    ],
    source: 'https://github.com/supabase/mcp',
  },
  {
    id: 'postgres',
    name: 'PostgreSQL',
    category: 'Data & cloud',
    summary: 'Inspect schemas and run restricted SQL on a database.',
    command: 'uvx',
    args: ['postgres-mcp', '--access-mode=restricted'],
    env: ['DATABASE_URI'],
    auth: 'env',
    readOnly: true,
    needs: 'uv (Python 3.12+)',
    steps: [
      'Export DATABASE_URI (postgresql://user@host/db) with a read-only database user.',
      '--access-mode=restricted allows reads only.',
    ],
    tools: [
      { name: 'list_schemas', args: 'none' },
      { name: 'execute_sql', args: 'sql' },
    ],
    source: 'https://github.com/crystaldba/postgres-mcp',
  },
  {
    id: 'stripe',
    name: 'Stripe',
    category: 'Data & cloud',
    summary: 'Read Stripe objects and docs through Stripe’s hosted server.',
    command: 'npx',
    args: [
      '-y',
      'mcp-remote',
      'https://mcp.stripe.com',
      '--header',
      'Authorization:Bearer ${STRIPE_AGENT_API_KEY}',
    ],
    env: ['STRIPE_AGENT_API_KEY'],
    auth: 'env',
    readOnly: false,
    needs: 'Node.js',
    steps: [
      'Create a Stripe agent API key with read permissions and export STRIPE_AGENT_API_KEY.',
      'From 11 January 2027 Stripe refuses every other key here, restricted keys too.',
      'The header holds only the variable name; mcp-remote reads the key from your environment.',
      'Or remove the two --header lines to sign in with OAuth in the browser.',
    ],
    tools: [
      { name: 'stripe_api_search', args: 'query' },
      { name: 'stripe_api_read', args: '' },
      { name: 'search_stripe_documentation', args: 'question' },
    ],
    source: 'https://docs.stripe.com/mcp',
  },
  {
    id: 'posthog',
    name: 'PostHog',
    category: 'Data & cloud',
    summary:
      'Read dashboards, insights, feature flags and errors, and run read-only queries.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.posthog.com/mcp?readonly=true'],
    env: [],
    auth: 'oauth',
    readOnly: true,
    needs: 'Node.js',
    steps: [
      'The first connection opens PostHog sign-in in your browser; US and EU projects both work.',
      '?readonly=true keeps it to tools that read.',
    ],
    tools: [
      { name: 'dashboards-get-all', args: '' },
      { name: 'insight-query', args: 'insightId' },
      { name: 'execute-sql', args: 'query' },
      { name: 'feature-flag-get-all', args: '' },
    ],
    source: 'https://posthog.com/docs/model-context-protocol',
  },
  {
    id: 'neon',
    name: 'Neon',
    category: 'Data & cloud',
    summary: 'List projects and tables and run SQL in a read-only transaction.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.neon.tech/mcp?readonly=true'],
    env: [],
    auth: 'oauth',
    readOnly: true,
    needs: 'Node.js',
    steps: [
      'The first connection opens Neon sign-in in your browser.',
      'Neon recommends it for development and test databases, not production.',
    ],
    tools: [
      { name: 'list_projects', args: '' },
      { name: 'describe_table_schema', args: 'projectId, tableName' },
      { name: 'run_sql', args: 'projectId, sql' },
    ],
    source: 'https://neon.com/docs/ai/neon-mcp-server',
  },
  {
    id: 'mongodb',
    name: 'MongoDB',
    category: 'Data & cloud',
    summary: 'Find, count and aggregate documents and read collection schemas.',
    command: 'npx',
    args: ['-y', 'mongodb-mcp-server@latest', '--readOnly'],
    env: ['MDB_MCP_CONNECTION_STRING'],
    auth: 'env',
    readOnly: true,
    needs: 'Node.js 20.19+ (22 or 24 recommended)',
    steps: [
      'Export MDB_MCP_CONNECTION_STRING with a read-only database user.',
      '--readOnly allows only reads, connections and metadata.',
    ],
    tools: [
      { name: 'find', args: 'database, collection, filter' },
      { name: 'aggregate', args: 'database, collection, pipeline' },
      { name: 'collection-schema', args: 'database, collection' },
    ],
    source: 'https://github.com/mongodb-js/mongodb-mcp-server',
  },
  {
    id: 'grafana',
    name: 'Grafana',
    category: 'Data & cloud',
    summary: 'Search dashboards, query Prometheus and Loki, and read alerts.',
    command: 'uvx',
    args: ['mcp-grafana', '--disable-write'],
    env: ['GRAFANA_URL', 'GRAFANA_SERVICE_ACCOUNT_TOKEN'],
    auth: 'env',
    readOnly: true,
    needs: 'uv (Python 3.10+)',
    steps: [
      'Export GRAFANA_URL and a GRAFANA_SERVICE_ACCOUNT_TOKEN with the Viewer role.',
      '--disable-write keeps it to tools that read.',
    ],
    tools: [
      { name: 'search_dashboards', args: 'query' },
      { name: 'query_prometheus', args: 'datasourceUid, expr' },
      { name: 'query_loki_logs', args: 'datasourceUid, logql' },
    ],
    source: 'https://github.com/grafana/mcp-grafana',
  },
  {
    id: 'filesystem',
    name: 'Filesystem',
    category: 'Local',
    summary: 'Read files in one folder you choose.',
    command: 'npx',
    args: [
      '-y',
      '@modelcontextprotocol/server-filesystem',
      '--read-only',
      '/path/to/folder',
    ],
    env: [],
    auth: 'none',
    readOnly: true,
    needs: 'Node.js 24+',
    placeholder: '/path/to/folder',
    steps: [
      'Replace /path/to/folder with the folder to share. Add more folders as extra arguments.',
    ],
    tools: [
      { name: 'read_text_file', args: 'path' },
      { name: 'list_directory', args: 'path' },
      { name: 'search_files', args: 'path, pattern' },
    ],
    source: 'https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem',
  },
  {
    id: 'git',
    name: 'Git',
    category: 'Local',
    summary: 'Status, log, diffs and commits of one repository.',
    command: 'uvx',
    args: ['mcp-server-git', '--repository', '/path/to/repo'],
    env: [],
    auth: 'none',
    readOnly: false,
    needs: 'uv',
    placeholder: '/path/to/repo',
    steps: [
      'Replace /path/to/repo with the repository. Without --repository the server can reach any repository.',
    ],
    tools: [
      { name: 'git_log', args: 'repo_path, max_count' },
      { name: 'git_diff', args: 'repo_path, target' },
    ],
    source: 'https://github.com/modelcontextprotocol/servers/tree/main/src/git',
  },
  {
    id: 'memory',
    name: 'Memory graph',
    category: 'Local',
    summary: 'A local knowledge graph steps can write to and search.',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-memory'],
    env: [],
    envOptional: ['MEMORY_FILE_PATH'],
    auth: 'none',
    readOnly: false,
    needs: 'Node.js 24+',
    steps: ['Export MEMORY_FILE_PATH to keep the graph in a file you choose.'],
    tools: [
      { name: 'search_nodes', args: 'query' },
      { name: 'read_graph', args: 'none' },
    ],
    source: 'https://github.com/modelcontextprotocol/servers/tree/main/src/memory',
  },
  {
    id: 'obsidian',
    name: 'Obsidian',
    category: 'Local',
    summary: 'Search, read and write the notes in your Obsidian vault.',
    command: 'npx',
    args: ['-y', 'obsidian-mcp-server'],
    env: ['OBSIDIAN_API_KEY'],
    envOptional: ['OBSIDIAN_BASE_URL', 'OBSIDIAN_READ_ONLY'],
    auth: 'env',
    readOnly: false,
    needs: 'Node.js 24+; Obsidian running with the Local REST API plugin',
    steps: [
      'In Obsidian, install the Local REST API community plugin and turn on its non-encrypted (HTTP) server.',
      'Export OBSIDIAN_API_KEY with the key the plugin shows.',
      'Export OBSIDIAN_READ_ONLY=true to remove every tool that writes. This is a community server, not one made by Obsidian.',
    ],
    tools: [
      { name: 'obsidian_search_notes', args: 'query' },
      { name: 'obsidian_get_note', args: 'path' },
      { name: 'obsidian_append_to_note', args: 'path, content' },
    ],
    source: 'https://github.com/cyanheads/obsidian-mcp-server',
  },
  {
    id: 'time',
    name: 'Time',
    category: 'Local',
    summary: 'The current time in any time zone, and conversions between zones.',
    command: 'uvx',
    args: ['mcp-server-time'],
    env: [],
    auth: 'none',
    readOnly: true,
    needs: 'uv (Python)',
    steps: ['Add --local-timezone=Europe/Paris (any IANA name) to set your own zone.'],
    tools: [
      { name: 'get_current_time', args: 'timezone' },
      { name: 'convert_time', args: 'source_timezone, time, target_timezone' },
    ],
    source: 'https://github.com/modelcontextprotocol/servers/tree/main/src/time',
  },
  {
    id: 'figma',
    name: 'Figma',
    category: 'Local',
    summary: 'Design context from the Figma desktop app for UI steps.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'http://127.0.0.1:3845/mcp'],
    env: [],
    auth: 'none',
    readOnly: true,
    needs: 'Figma desktop app with Dev Mode (paid Dev or Full seat)',
    steps: [
      'In Figma desktop, open Dev Mode and turn on the desktop MCP server. It listens only on this computer.',
    ],
    tools: [
      { name: 'get_design_context', args: 'node id' },
      { name: 'get_screenshot', args: 'node id' },
    ],
    source: 'https://developers.figma.com/docs/figma-mcp-server/',
  },
  {
    id: 'vercel',
    name: 'Vercel',
    category: 'Apps & releases',
    summary: 'Search Vercel docs, list deployments and read runtime errors.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.vercel.com'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: ['The first connection opens Vercel sign-in in your browser.'],
    tools: [
      { name: 'search_vercel_documentation', args: 'topic' },
      { name: 'list_deployments', args: 'projectId' },
      { name: 'get_runtime_errors', args: 'projectId' },
    ],
    source: 'https://vercel.com/docs/agent-resources/vercel-mcp',
  },
  {
    id: 'firebase',
    name: 'Firebase',
    category: 'Apps & releases',
    summary:
      'Firebase projects, Crashlytics issues and app data through the official server.',
    command: 'npx',
    args: ['-y', 'firebase-tools@latest', 'mcp'],
    env: [],
    auth: 'login',
    readOnly: false,
    needs: 'Node.js 20+',
    steps: [
      'Run npx firebase-tools login once in a terminal (or set up Application Default Credentials).',
      'Add --only crashlytics (or another feature) to the arguments to keep the tool list short.',
    ],
    tools: [
      { name: 'crashlytics_list_events', args: 'appId, issueId' },
      { name: 'crashlytics_get_issue', args: 'appId, issueId' },
    ],
    source: 'https://firebase.google.com/docs/ai-assistance/mcp-server',
  },
  {
    id: 'netlify',
    name: 'Netlify',
    category: 'Apps & releases',
    summary: 'Deploy sites and read projects and deploys through the official server.',
    command: 'npx',
    args: ['-y', '@netlify/mcp'],
    env: [],
    envOptional: ['NETLIFY_PERSONAL_ACCESS_TOKEN'],
    auth: 'login',
    readOnly: false,
    needs: 'Node.js 22+',
    steps: [
      'Sign in once with npx netlify login, or export NETLIFY_PERSONAL_ACCESS_TOKEN for unattended runs.',
      'Deploying is publishing: put an Approval before the step that deploys.',
    ],
    tools: [
      {
        name: 'netlify-deploy-services-updater',
        args: 'operation (deploy-site), params',
      },
      { name: 'netlify-deploy-services-reader', args: 'operation, params' },
    ],
    source:
      'https://docs.netlify.com/build/build-with-ai/agent-setup-guides/agent-setup-overview/#mcp-server-support',
  },
  {
    id: 'webflow',
    name: 'Webflow',
    category: 'Apps & releases',
    summary: 'Read and update sites, pages and CMS collections, and publish a site.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.webflow.com/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: [
      'The first connection opens Webflow sign-in in your browser; choose the sites it may use.',
      'Put an Approval before any step that publishes a site.',
    ],
    tools: [
      { name: 'data_sites_tool', args: 'actions' },
      { name: 'data_pages_tool', args: 'actions' },
      { name: 'data_cms_tool', args: 'actions' },
    ],
    source: 'https://developers.webflow.com/mcp/reference/overview',
  },
  {
    id: 'lovable',
    name: 'Lovable',
    category: 'Apps & releases',
    summary:
      'Lovable projects: read files and diffs, send changes and publish, through the official server.',
    command: 'npx',
    args: [
      '-y',
      'mcp-remote',
      'https://mcp.lovable.dev',
      '--header',
      'Lovable-API-Key:${LOVABLE_API_KEY}',
    ],
    env: ['LOVABLE_API_KEY'],
    auth: 'env',
    readOnly: false,
    needs: 'Node.js; an API key needs a Lovable Business or Enterprise plan',
    steps: [
      'With a Business or Enterprise plan, create an API key in Lovable and export LOVABLE_API_KEY. The header holds only the variable name.',
      'On other plans, remove the two --header lines and sign in with OAuth in the browser the first time the server starts.',
      'Lovable syncs with GitHub on its active branch; a push there reaches the project, and publishing stays a separate step.',
    ],
    tools: [
      { name: 'list_projects', args: '' },
      { name: 'deploy_project', args: 'project id' },
    ],
    source: 'https://docs.lovable.dev/integrations/lovable-mcp-server',
  },
  {
    id: 'mobile-mcp',
    name: 'Mobile devices',
    category: 'Apps & releases',
    summary:
      'Drive iOS simulators, Android emulators and devices to test an app: tap, type, swipe, screenshots.',
    command: 'npx',
    args: ['-y', '@mobilenext/mobile-mcp@latest'],
    env: [],
    envOptional: ['MOBILEMCP_DISABLE_TELEMETRY'],
    auth: 'none',
    readOnly: false,
    needs: 'Node.js 20+, Android SDK (adb) and/or Xcode, a booted simulator or emulator',
    steps: [
      'Start an emulator or simulator (or connect a device) before the run.',
      'It sends usage telemetry by default; export MOBILEMCP_DISABLE_TELEMETRY=1 to turn that off.',
    ],
    tools: [
      { name: 'mobile_list_available_devices', args: '' },
      { name: 'mobile_launch_app', args: 'packageName' },
      { name: 'mobile_take_screenshot', args: '' },
      { name: 'mobile_list_elements_on_screen', args: '' },
    ],
    source: 'https://github.com/mobile-next/mobile-mcp',
  },
  {
    id: 'maestro',
    name: 'Maestro',
    category: 'Apps & releases',
    summary:
      'Run Maestro UI flows and inspect screens on mobile simulators and emulators.',
    command: 'maestro',
    args: ['mcp'],
    env: [],
    envOptional: ['MAESTRO_CLOUD_API_KEY'],
    auth: 'none',
    readOnly: false,
    needs: 'Maestro CLI (and Java); a booted simulator or emulator',
    steps: [
      'Install the Maestro CLI (curl -fsSL "https://get.maestro.mobile.dev" | bash) and boot a simulator or emulator.',
      'Export MAESTRO_CLOUD_API_KEY only to run flows on Maestro Cloud devices.',
    ],
    tools: [
      { name: 'list_devices', args: '' },
      { name: 'run', args: 'flow' },
      { name: 'inspect_screen', args: 'device' },
      { name: 'take_screenshot', args: 'device' },
    ],
    source:
      'https://github.com/mobile-dev-inc/maestro-docs/blob/main/introduction/get-started/maestro-mcp.md',
  },
  {
    id: 'clickup',
    name: 'ClickUp',
    category: 'Work & docs',
    summary: 'Find, read and create tasks and docs in your ClickUp workspace.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.clickup.com/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: [
      'The first connection opens ClickUp sign-in in your browser. API keys are not supported.',
    ],
    tools: [
      {
        name: 'clickup_search',
        args: 'keywords, filters',
      },
      {
        name: 'clickup_get_task',
        args: 'task_id',
      },
      {
        name: 'clickup_create_task',
        args: 'name, list_id',
      },
      {
        name: 'clickup_get_workspace_hierarchy',
        args: '',
      },
    ],
    source:
      'https://developer.clickup.com/docs/connect-an-ai-assistant-to-clickups-mcp-server-1',
  },
  {
    id: 'trello',
    name: 'Trello',
    category: 'Work & docs',
    summary: 'Read boards and cards, search, and create or move cards.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.trello.com/v1'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: [
      'The first connection opens Trello sign-in: pick the workspaces and the permissions (Read, Write, Search). Granting only Read keeps it read-only.',
      'Works on every Trello plan. Every tool takes an action; board and card URLs work as IDs.',
    ],
    tools: [
      {
        name: 'trelloReadBoard',
        args: 'action, boardId',
      },
      {
        name: 'trelloReadCard',
        args: 'action, cardId',
      },
      {
        name: 'trelloWriteCard',
        args: 'action, listId, name, due',
      },
      {
        name: 'trelloReadMember',
        args: 'action',
      },
    ],
    source:
      'https://support.atlassian.com/trello/docs/connect-trello-to-ai-assistants-with-trello-mcp/',
  },
  {
    id: 'granola',
    name: 'Granola',
    category: 'Work & docs',
    summary: 'Search your meeting notes and transcripts.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.granola.ai/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: [
      'The first connection opens Granola sign-in in your browser.',
      'The free plan covers notes from the last 30 days; transcripts need a paid plan.',
    ],
    tools: [
      {
        name: 'search_meetings',
        args: 'query',
      },
      {
        name: 'get_meetings',
        args: '',
      },
      {
        name: 'get_meeting_transcript',
        args: 'meeting',
      },
    ],
    source: 'https://docs.granola.ai/help-center/sharing/integrations/mcp',
  },
  {
    id: 'fireflies',
    name: 'Fireflies.ai',
    category: 'Work & docs',
    summary: 'Search meeting transcripts and summaries.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://api.fireflies.ai/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: [
      'The first connection opens Fireflies sign-in in your browser.',
      'The server can also share, rename and upload meetings; keep AI steps that use it at a permission level you trust.',
    ],
    tools: [
      {
        name: 'fireflies_search',
        args: 'query',
      },
      {
        name: 'fireflies_get_transcripts',
        args: 'keyword, fromDate, toDate, limit',
      },
      {
        name: 'fireflies_get_summary',
        args: 'transcriptId',
      },
    ],
    source: 'https://docs.fireflies.ai/getting-started/mcp-configuration',
  },
  {
    id: 'calendly',
    name: 'Calendly',
    category: 'Work & docs',
    summary: 'Your event types and booked meetings, and scheduling.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.calendly.com'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: [
      'The first connection opens Calendly sign-in in your browser.',
      'It can cancel events. Routing forms need the Teams plan.',
    ],
    tools: [
      {
        name: 'users-get_current_user',
        args: '',
      },
      {
        name: 'event_types-list_event_types',
        args: '',
      },
      {
        name: 'meetings-list_events',
        args: '',
      },
    ],
    source: 'https://developer.calendly.com/docs/mcp/calendly-mcp-server',
  },
  {
    id: 'excel',
    name: 'Excel workbooks',
    category: 'Work & docs',
    summary: 'Read spreadsheets in a folder you choose, without Excel installed.',
    command: 'uvx',
    args: [
      'excel-mcp-server',
      'stdio',
      '--allow-dir',
      '/path/to/workbooks',
      '--read-only',
    ],
    env: [],
    auth: 'none',
    readOnly: true,
    needs: 'uv (Python)',
    steps: [
      'Replace /path/to/workbooks with the folder that holds the workbooks; the server reads nothing outside it.',
      'Remove --read-only to let it write cells and sheets.',
    ],
    tools: [
      {
        name: 'describe_workbook',
        args: 'path',
      },
      {
        name: 'read_range',
        args: 'path, sheet, range',
      },
      {
        name: 'export_csv',
        args: 'path, sheet',
      },
    ],
    placeholder: '/path/to/workbooks',
    source: 'https://github.com/haris-musa/excel-mcp-server',
  },
  {
    id: 'attio',
    name: 'Attio',
    category: 'Business & sales',
    summary: 'Search and update people, companies, deals, notes and tasks in your CRM.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.attio.com/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: [
      'The first connection opens Attio sign-in in your browser; no API key is needed.',
    ],
    tools: [
      {
        name: 'search-records',
        args: 'query',
      },
      {
        name: 'list-records',
        args: 'object, filters',
      },
      {
        name: 'create-note',
        args: 'parent, content',
      },
      {
        name: 'create-task',
        args: 'content, deadline',
      },
    ],
    source: 'https://docs.attio.com/mcp/overview',
  },
  {
    id: 'pipedrive',
    name: 'Pipedrive',
    category: 'Business & sales',
    summary: 'Find and update deals, contacts and activities.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.pipedrive.ai/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: [
      'The first connection opens Pipedrive sign-in in your browser. Available on every plan, within its usage limits; Projects tools need the Projects add-on.',
    ],
    tools: [
      {
        name: 'searchDeals',
        args: 'term',
      },
      {
        name: 'getDeals',
        args: '',
      },
      {
        name: 'addDeal',
        args: 'title',
      },
      {
        name: 'updateDeal',
        args: 'id',
      },
    ],
    source: 'https://support.pipedrive.com/en/article/mcp-tools',
  },
  {
    id: 'klaviyo',
    name: 'Klaviyo',
    category: 'Business & sales',
    summary: 'Email and SMS campaign and flow reports, read-only.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.klaviyo.com/mcp?read-only=true'],
    env: [],
    auth: 'oauth',
    readOnly: true,
    needs: 'Node.js',
    steps: [
      'The first connection opens Klaviyo sign-in; you need the Owner, Admin or Manager role.',
      'This setup is read-only. Remove ?read-only=true from the address only if workflows should create campaigns.',
    ],
    tools: [
      {
        name: 'get_campaigns',
        args: '',
      },
      {
        name: 'get_campaign_report',
        args: 'campaign',
      },
      {
        name: 'get_flows',
        args: '',
      },
      {
        name: 'get_profiles',
        args: '',
      },
    ],
    source: 'https://developers.klaviyo.com/en/docs/connect_to_the_klaviyo_mcp_server',
  },
  {
    id: 'google-analytics',
    name: 'Google Analytics',
    category: 'Business & sales',
    summary: 'Traffic and realtime reports for your GA4 properties, read-only.',
    command: 'pipx',
    args: ['run', 'analytics-mcp'],
    env: ['GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_CLOUD_PROJECT'],
    auth: 'login',
    readOnly: true,
    needs:
      'pipx and the gcloud CLI; a Google Cloud project with the Analytics Admin and Data APIs',
    steps: [
      'Enable the Google Analytics Admin API and Data API in a Google Cloud project.',
      'Run gcloud auth application-default login --scopes https://www.googleapis.com/auth/analytics.readonly,https://www.googleapis.com/auth/cloud-platform.',
      'Export GOOGLE_APPLICATION_CREDENTIALS (the path it prints) and GOOGLE_CLOUD_PROJECT (your project ID).',
    ],
    tools: [
      {
        name: 'get_account_summaries',
        args: '',
      },
      {
        name: 'run_report',
        args: 'property_id, date_ranges, dimensions, metrics',
      },
      {
        name: 'run_realtime_report',
        args: 'property_id, dimensions, metrics',
      },
    ],
    source: 'https://github.com/googleanalytics/google-analytics-mcp',
  },
  {
    id: 'square',
    name: 'Square',
    category: 'Business & sales',
    summary: 'Payments, orders, customers and the catalog of your Square business.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.squareup.com/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: [
      'The first connection opens Square sign-in; choose the access level there.',
      'It works on your live business data only, not a sandbox.',
    ],
    tools: [
      {
        name: 'get_service_info',
        args: 'service',
      },
      {
        name: 'get_type_info',
        args: 'service, method',
      },
      {
        name: 'make_api_request',
        args: 'service, method, request',
      },
    ],
    source: 'https://developer.squareup.com/docs/mcp',
  },
  {
    id: 'xero',
    name: 'Xero',
    category: 'Business & sales',
    summary: 'Invoices, contacts, payments and profit and loss from Xero.',
    command: 'npx',
    args: ['-y', '@xeroapi/xero-mcp-server@latest'],
    env: ['XERO_CLIENT_ID', 'XERO_CLIENT_SECRET'],
    auth: 'env',
    readOnly: false,
    needs: 'Node.js; a Xero Custom Connection',
    steps: [
      'Create a Custom Connection in the Xero developer portal with the scopes the workflows need (fewer scopes, fewer tools).',
      'Export XERO_CLIENT_ID and XERO_CLIENT_SECRET from it.',
    ],
    tools: [
      {
        name: 'list-invoices',
        args: 'page, contactIds',
      },
      {
        name: 'list-contacts',
        args: 'searchTerm, page',
      },
      {
        name: 'list-profit-and-loss',
        args: 'fromDate, toDate, timeframe',
      },
    ],
    source: 'https://github.com/XeroAPI/xero-mcp-server',
  },
  {
    id: 'kiwi',
    name: 'Kiwi.com flights',
    category: 'Travel & sports',
    summary: 'Search flights with prices and booking links. No account needed.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.kiwi.com'],
    env: [],
    auth: 'none',
    readOnly: false,
    needs: 'Node.js',
    steps: ['No sign-in. Nothing is booked: results link to Kiwi.com.'],
    tools: [
      {
        name: 'search-flight',
        args: 'flyFrom, flyTo, departureDate, returnDate, adults, currency',
      },
    ],
    source: 'https://www.kiwi.com/ag/pages/mcp/',
  },
  {
    id: 'airbnb',
    name: 'Airbnb search',
    category: 'Travel & sports',
    summary: 'Search stays and read listing details. No account needed.',
    command: 'npx',
    args: ['-y', '@openbnb/mcp-server-airbnb'],
    env: [],
    auth: 'none',
    readOnly: true,
    needs: 'Node.js 22 or later',
    steps: ['No sign-in. It follows Airbnb’s robots.txt; leave it that way.'],
    tools: [
      {
        name: 'airbnb_search',
        args: 'location, checkin, checkout, adults',
      },
      {
        name: 'airbnb_listing_details',
        args: 'id, checkin, checkout',
      },
    ],
    source: 'https://github.com/openbnb-org/mcp-server-airbnb',
  },
  {
    id: 'open-meteo',
    name: 'Open-Meteo weather',
    category: 'Travel & sports',
    summary: 'Forecasts, past weather and air quality for any place. Free, no key.',
    command: 'npx',
    args: ['-y', '-p', 'open-meteo-mcp-server', 'open-meteo-mcp-server'],
    env: [],
    auth: 'none',
    readOnly: true,
    needs: 'Node.js 22 or later',
    steps: ['No sign-in or key.'],
    tools: [
      {
        name: 'geocoding',
        args: 'name',
      },
      {
        name: 'weather_forecast',
        args: 'latitude, longitude, forecast_days',
      },
      {
        name: 'weather_archive',
        args: 'latitude, longitude, start_date, end_date',
      },
    ],
    source: 'https://github.com/cmer81/open-meteo-mcp',
  },
  {
    id: 'strava',
    name: 'Strava',
    category: 'Travel & sports',
    summary: 'Your activities, fitness trends and gear, read-only.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.strava.com/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: true,
    needs: 'Node.js',
    steps: [
      'The first connection opens Strava sign-in in your browser; it needs a paid Strava subscription.',
      'It cannot upload, edit or delete anything.',
    ],
    tools: [
      {
        name: 'list_activities',
        args: '',
      },
      {
        name: 'get_activity_streams',
        args: 'activity',
      },
      {
        name: 'get_athlete_profile',
        args: '',
      },
    ],
    source:
      'https://support.strava.com/en-us/articles/15401531-how-do-i-connect-strava-to-an-ai-assistant',
  },
  {
    id: 'youtube-transcript',
    name: 'YouTube transcripts',
    category: 'Media & design',
    summary: 'The transcript and details of a YouTube video.',
    command: 'uvx',
    args: [
      '--from',
      'git+https://github.com/jkawamoto/mcp-youtube-transcript@v0.8.5',
      'mcp-youtube-transcript',
    ],
    env: [],
    envOptional: ['WEBSHARE_PROXY_USERNAME', 'WEBSHARE_PROXY_PASSWORD'],
    auth: 'none',
    readOnly: true,
    needs: 'uv (Python) and git',
    steps: [
      'No sign-in. If YouTube blocks your address, export WEBSHARE_PROXY_USERNAME and WEBSHARE_PROXY_PASSWORD for a Webshare proxy.',
    ],
    tools: [
      {
        name: 'get_transcript',
        args: 'url, lang',
      },
      {
        name: 'get_timed_transcript',
        args: 'url, lang',
      },
      {
        name: 'get_video_info',
        args: 'url',
      },
    ],
    source: 'https://github.com/jkawamoto/mcp-youtube-transcript',
  },
  {
    id: 'duckduckgo',
    name: 'DuckDuckGo search',
    category: 'Web & research',
    summary: 'Free web search and page reading, no API key.',
    command: 'uvx',
    args: ['--with', 'duckduckgo-mcp-server[browser]', 'duckduckgo-mcp-server'],
    env: [],
    auth: 'none',
    readOnly: true,
    needs: 'uv (Python)',
    steps: [
      'No sign-in or key. The browser extra is needed: DuckDuckGo blocks plain requests.',
    ],
    tools: [
      {
        name: 'search',
        args: 'query, max_results',
      },
      {
        name: 'fetch_content',
        args: 'url',
      },
    ],
    source: 'https://github.com/nickclyde/duckduckgo-mcp-server',
  },
  {
    id: 'apify',
    name: 'Apify',
    category: 'Web & research',
    summary:
      'Ready-made scrapers for sites like Instagram, TikTok, Google Maps and YouTube.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.apify.com'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: [
      'The first connection opens Apify sign-in in your browser.',
      'Scraper runs are billed to your Apify account (the free plan includes a small monthly credit); set maxTotalChargeUsd in callOptions to cap a run.',
    ],
    tools: [
      {
        name: 'search-actors',
        args: 'keywords, limit',
      },
      {
        name: 'fetch-actor-details',
        args: 'actor',
      },
      {
        name: 'call-actor',
        args: 'actor, input, callOptions',
      },
    ],
    source: 'https://github.com/apify/apify-mcp-server',
  },
  {
    id: 'microsoft-learn',
    name: 'Microsoft Learn',
    category: 'Web & research',
    summary: 'Search official Microsoft and Azure documentation and code samples.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://learn.microsoft.com/api/mcp'],
    env: [],
    auth: 'none',
    readOnly: true,
    needs: 'Node.js',
    steps: [
      'No sign-in required. Start with microsoft_docs_search and use microsoft_docs_fetch to read a result.',
      'Microsoft receives your search text and documentation URLs. Keep private data out of queries.',
    ],
    tools: [
      { name: 'microsoft_docs_search', args: 'query' },
      { name: 'microsoft_docs_fetch', args: 'url' },
      { name: 'microsoft_code_sample_search', args: 'query' },
    ],
    source: 'https://github.com/MicrosoftDocs/mcp',
  },
  {
    id: 'openai-docs',
    name: 'OpenAI Docs',
    category: 'Web & research',
    summary: 'Look up OpenAI API guides and reference documentation.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://developers.openai.com/mcp'],
    env: [],
    auth: 'none',
    readOnly: true,
    needs: 'Node.js',
    steps: [
      'No sign-in or API key required. Use search_openai_docs with a topic such as Responses API streaming.',
      'OpenAI receives the query. Keep private data out of searches.',
    ],
    tools: [{ name: 'search_openai_docs', args: 'query' }],
    source: 'https://developers.openai.com/learn/docs-mcp',
  },
  // Checked in December 2026 (v1.1.0).
  {
    id: 'hubspot',
    name: 'HubSpot',
    category: 'Business & sales',
    summary: 'Search CRM contacts, companies, deals and tickets, and update them.',
    command: 'npx',
    args: [
      '-y',
      'mcp-remote',
      'https://mcp.hubspot.com',
      '3334',
      '--static-oauth-client-info',
      '{"client_id":"${HUBSPOT_MCP_CLIENT_ID}","client_secret":"${HUBSPOT_MCP_CLIENT_SECRET}"}',
    ],
    env: ['HUBSPOT_MCP_CLIENT_ID', 'HUBSPOT_MCP_CLIENT_SECRET'],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js, and a HubSpot MCP connector (client ID and secret)',
    steps: [
      'In HubSpot, create an MCP connector with the redirect URL http://localhost:3334/oauth/callback.',
      'Export its client ID and secret in your shell profile, then restart Orchevia.',
      'The first connection opens HubSpot sign-in in your browser.',
    ],
    tools: [
      { name: 'search_crm_objects', args: '' },
      { name: 'get_crm_objects', args: '' },
      { name: 'manage_crm_objects', args: '' },
      { name: 'get_user_details', args: '' },
    ],
    source:
      'https://developers.hubspot.com/docs/apps/developer-platform/build-apps/integrate-with-the-remote-hubspot-mcp-server',
  },
  {
    id: 'asana',
    name: 'Asana',
    category: 'Work & docs',
    summary: 'Find tasks and projects, read their history, and create tasks.',
    command: 'npx',
    args: [
      '-y',
      'mcp-remote',
      'https://mcp.asana.com/v2/mcp',
      '3334',
      '--static-oauth-client-info',
      '{"client_id":"${ASANA_CLIENT_ID}","client_secret":"${ASANA_CLIENT_SECRET}"}',
    ],
    env: ['ASANA_CLIENT_ID', 'ASANA_CLIENT_SECRET'],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js, and an Asana MCP app (client ID and secret)',
    steps: [
      'In the Asana developer console, create an MCP app with the redirect URL http://localhost:3334/oauth/callback.',
      'Export its client ID and secret in your shell profile, then restart Orchevia.',
      'The first connection opens Asana sign-in in your browser. Asana does not support mcp-remote itself.',
    ],
    tools: [
      { name: 'search_objects', args: '' },
      { name: 'get_my_tasks', args: '' },
      { name: 'get_task', args: '' },
      { name: 'create_tasks', args: '' },
    ],
    source:
      'https://developers.asana.com/docs/connecting-mcp-clients-to-asanas-v2-server',
  },
  {
    id: 'box',
    name: 'Box',
    category: 'Work & docs',
    summary: 'Search folders and files, read their content, and ask Box AI.',
    command: 'npx',
    args: [
      '-y',
      'mcp-remote',
      'https://mcp.box.com',
      '3334',
      '--static-oauth-client-info',
      '{"client_id":"${BOX_MCP_CLIENT_ID}","client_secret":"${BOX_MCP_CLIENT_SECRET}"}',
    ],
    env: ['BOX_MCP_CLIENT_ID', 'BOX_MCP_CLIENT_SECRET'],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js, and Box MCP integration credentials from an admin',
    steps: [
      'In the Box Admin Console, under Integrations, add MCP integration credentials with the redirect URI http://localhost:3334/oauth/callback.',
      'Export the client ID and secret in your shell profile, then restart Orchevia.',
      'The first connection opens Box sign-in in your browser.',
    ],
    tools: [
      { name: 'who_am_i', args: '' },
      { name: 'search_files_keyword', args: '' },
      { name: 'list_folder_content_by_folder_id', args: 'folder_id' },
      { name: 'get_file_content', args: '' },
    ],
    source: 'https://developer.box.com/guides/box-mcp/remote/',
  },
  {
    id: 'deepl',
    name: 'DeepL',
    category: 'Work & docs',
    summary: 'Translate text and whole documents, and rephrase text.',
    command: 'npx',
    args: ['-y', 'deepl-mcp-server'],
    env: ['DEEPL_API_KEY'],
    auth: 'env',
    readOnly: false,
    needs: 'Node.js 18+, and a DeepL API key',
    steps: [
      'Create a DeepL API key and export DEEPL_API_KEY.',
      'translate-document writes the translated file to your disk.',
    ],
    tools: [
      { name: 'translate-text', args: 'text, targetLangCode' },
      { name: 'translate-document', args: 'inputFile, targetLangCode' },
      { name: 'rephrase-text', args: 'text' },
    ],
    source: 'https://github.com/DeepL/deepl-mcp-server',
  },
  {
    id: 'n8n',
    name: 'n8n',
    category: 'Work & docs',
    summary: 'Find your n8n workflows and run the ones you enable for MCP.',
    command: 'npx',
    args: [
      '-y',
      'mcp-remote',
      'https://YOUR_N8N_HOST/mcp-server/http',
      '--header',
      'Authorization:Bearer ${N8N_MCP_TOKEN}',
    ],
    env: ['N8N_MCP_TOKEN'],
    auth: 'env',
    readOnly: false,
    needs: 'Node.js, and n8n with instance-level MCP enabled',
    steps: [
      'In n8n, turn on instance-level MCP and enable each workflow you want to reach.',
      'Copy the access token from the API key tab and export N8N_MCP_TOKEN.',
      'Replace YOUR_N8N_HOST with your n8n address.',
    ],
    tools: [
      { name: 'search_workflows', args: '' },
      { name: 'execute_workflow', args: '' },
    ],
    placeholder: 'YOUR_N8N_HOST',
    source: 'https://docs.n8n.io/connect/connect-to-n8n-mcp-server',
  },
  {
    id: 'wordpress-com',
    name: 'WordPress.com',
    category: 'Apps & releases',
    summary:
      'Read and manage posts, comments and settings of WordPress.com and Jetpack sites.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://public-api.wordpress.com/wpcom/v2/mcp/v1'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js, and a WordPress.com account',
    steps: [
      'The first connection opens WordPress.com sign-in in your browser.',
      'Use search to find an action, describe to see its fields, then execute to run it.',
    ],
    tools: [
      { name: 'search', args: '' },
      { name: 'describe', args: '' },
      { name: 'execute', args: 'name, wpcom_site, input' },
    ],
    source: 'https://developer.wordpress.com/docs/mcp/',
  },
  {
    id: 'shopify-dev',
    name: 'Shopify developer docs',
    category: 'Apps & releases',
    summary: 'Search Shopify’s developer docs and check GraphQL code. No store access.',
    command: 'npx',
    args: ['-y', '@shopify/dev-mcp@latest'],
    env: [],
    auth: 'none',
    readOnly: true,
    needs: 'Node.js',
    steps: [
      'Nothing to sign in to. This server does not reach your store.',
      'Set OPT_OUT_INSTRUMENTATION=true to turn off Shopify’s usage reporting.',
    ],
    tools: [
      { name: 'learn_shopify_api', args: 'api' },
      { name: 'search_docs_chunks', args: '' },
      { name: 'validate_graphql_codeblocks', args: '' },
    ],
    source: 'https://shopify.dev/docs/apps/build/devmcp',
  },
  {
    id: 'zotero',
    name: 'Zotero',
    category: 'Web & research',
    summary: 'Search your reference library and read item details and PDF text.',
    command: 'zotero-mcp',
    args: [],
    env: ['ZOTERO_LOCAL'],
    auth: 'env',
    readOnly: false,
    needs: 'Zotero running, and uv tool install zotero-mcp-server',
    steps: [
      'Run uv tool install zotero-mcp-server. It is a community project, not one of Zotero’s own.',
      'In Zotero’s settings, allow other applications on this computer to communicate with Zotero.',
      'Export ZOTERO_LOCAL=true and restart Orchevia.',
    ],
    tools: [
      { name: 'zotero_search_items', args: 'query' },
      { name: 'zotero_get_item_metadata', args: '' },
      { name: 'zotero_get_item_fulltext', args: '' },
    ],
    source: 'https://github.com/54yyyu/zotero-mcp',
  },
  {
    id: 'chrome-devtools',
    name: 'Chrome DevTools',
    category: 'Code & tickets',
    summary:
      'Open pages in Chrome and inspect console errors, network requests and performance.',
    command: 'npx',
    args: [
      '-y',
      'chrome-devtools-mcp@latest',
      '--headless',
      '--isolated',
      '--no-usage-statistics',
      '--no-performance-crux',
    ],
    env: [],
    auth: 'none',
    readOnly: false,
    needs: 'Node.js LTS and Google Chrome',
    steps: [
      'Nothing to sign in to. --isolated uses a temporary profile, so your own logins stay out.',
      'The last two flags stop usage statistics and sending page addresses to Google’s field data service.',
    ],
    tools: [
      { name: 'navigate_page', args: 'url' },
      { name: 'list_console_messages', args: '' },
      { name: 'list_network_requests', args: '' },
      { name: 'take_snapshot', args: '' },
    ],
    source: 'https://github.com/ChromeDevTools/chrome-devtools-mcp',
  },
  {
    id: 'postman',
    name: 'Postman',
    category: 'Code & tickets',
    summary: 'Read workspaces and collections, run collections and edit them.',
    command: 'npx',
    args: ['-y', '@postman/postman-mcp-server'],
    env: ['POSTMAN_API_KEY'],
    auth: 'env',
    readOnly: false,
    needs: 'Node.js, and a Postman API key',
    steps: [
      'Create a Postman API key and export POSTMAN_API_KEY.',
      'EU accounts: add --region and eu as two arguments.',
    ],
    tools: [
      { name: 'getWorkspaces', args: '' },
      { name: 'getCollections', args: '' },
      { name: 'getCollection', args: '' },
      { name: 'runCollection', args: '' },
    ],
    source: 'https://github.com/postmanlabs/postman-mcp-server',
  },
  {
    id: 'sonarqube',
    name: 'SonarQube',
    category: 'Code & tickets',
    summary: 'Read code issues, quality gate status and measures.',
    command: 'docker',
    args: [
      'run',
      '-i',
      '--rm',
      '--init',
      '-e',
      'SONARQUBE_TOKEN',
      '-e',
      'SONARQUBE_ORG',
      '--env=SONARQUBE_READ_ONLY=true',
      'sonarsource/sonarqube-mcp',
    ],
    env: ['SONARQUBE_TOKEN'],
    envOptional: ['SONARQUBE_ORG'],
    auth: 'env',
    readOnly: true,
    needs: 'Docker, and a SonarQube user token',
    steps: [
      'SonarQube Cloud: export SONARQUBE_TOKEN, and SONARQUBE_ORG if you belong to several organizations.',
      'SonarQube Server: export SONARQUBE_URL and replace SONARQUBE_ORG with SONARQUBE_URL in the arguments.',
    ],
    tools: [
      { name: 'search_my_sonarqube_projects', args: '' },
      { name: 'search_sonar_issues_in_projects', args: '' },
      { name: 'get_project_quality_gate_status', args: 'projectKey' },
      { name: 'get_component_measures', args: '' },
    ],
    source: 'https://github.com/SonarSource/sonarqube-mcp-server',
  },
  {
    id: 'datadog',
    name: 'Datadog',
    category: 'Data & cloud',
    summary: 'Search logs, monitors, incidents and dashboards, and read metrics.',
    command: 'npx',
    args: [
      '-y',
      'mcp-remote',
      'https://mcp.datadoghq.com/v1/mcp',
      '--header',
      'Authorization:Bearer ${DATADOG_ACCESS_TOKEN}',
    ],
    env: ['DATADOG_ACCESS_TOKEN'],
    auth: 'env',
    readOnly: false,
    needs: 'Node.js, and a Datadog personal or service access token',
    steps: [
      'Create an access token with the MCP Read permission and export DATADOG_ACCESS_TOKEN.',
      'Other Datadog sites use their own address, e.g. https://mcp.datadoghq.eu/v1/mcp.',
    ],
    tools: [
      { name: 'search_datadog_logs', args: '' },
      { name: 'search_datadog_monitors', args: '' },
      { name: 'search_datadog_incidents', args: '' },
      { name: 'get_datadog_metric', args: '' },
    ],
    source: 'https://docs.datadoghq.com/mcp_server/setup/',
  },
  {
    id: 'elasticsearch',
    name: 'Elasticsearch',
    category: 'Data & cloud',
    summary: 'Search indices and run ES|QL through Elastic Agent Builder.',
    command: 'npx',
    args: [
      '-y',
      'mcp-remote',
      'https://YOUR_KIBANA_HOST/api/agent_builder/mcp',
      '--header',
      'Authorization:ApiKey ${ELASTIC_API_KEY}',
    ],
    env: ['ELASTIC_API_KEY'],
    auth: 'env',
    readOnly: false,
    needs: 'Node.js, and Elastic 9.2+ or Serverless',
    steps: [
      'Create an API key with read access to the indices you need and the Agent Builder read privilege, then export ELASTIC_API_KEY.',
      'Replace YOUR_KIBANA_HOST with your Kibana address. The old elasticsearch MCP server is deprecated.',
    ],
    tools: [
      { name: 'platform_core_search', args: 'query' },
      { name: 'platform_core_list_indices', args: '' },
      { name: 'platform_core_get_index_mapping', args: '' },
      { name: 'platform_core_execute_esql', args: 'query' },
    ],
    placeholder: 'YOUR_KIBANA_HOST',
    source:
      'https://www.elastic.co/docs/explore-analyze/ai-features/agent-builder/mcp-server',
  },
  {
    id: 'bigquery',
    name: 'BigQuery',
    category: 'Data & cloud',
    summary: 'List datasets and tables and run SQL in BigQuery.',
    command: 'npx',
    args: ['-y', '@toolbox-sdk/server', '--prebuilt', 'bigquery', '--stdio'],
    env: ['BIGQUERY_PROJECT'],
    auth: 'login',
    readOnly: false,
    needs: 'Node.js, the gcloud CLI and a Google Cloud project',
    steps: [
      'Sign in once: gcloud auth application-default login.',
      'Export BIGQUERY_PROJECT. Give the account read-only BigQuery roles to keep data safe.',
    ],
    tools: [
      { name: 'list_dataset_ids', args: '' },
      { name: 'list_table_ids', args: '' },
      { name: 'get_table_info', args: '' },
      { name: 'execute_sql', args: 'sql' },
    ],
    source:
      'https://docs.cloud.google.com/bigquery/docs/pre-built-tools-with-mcp-toolbox',
  },
  {
    id: 'kubernetes',
    name: 'Kubernetes',
    category: 'Data & cloud',
    summary: 'Read pods, logs, events and resources of your cluster.',
    command: 'npx',
    args: [
      '-y',
      'kubernetes-mcp-server@latest',
      '--config',
      '/path/to/kubernetes-mcp.toml',
    ],
    env: [],
    auth: 'login',
    // Only the person's own file decides it.
    readOnly: false,
    needs: 'Node.js, and a working kubeconfig',
    steps: [
      'Create the TOML file with the line read_only = true and put its path in the arguments. Without that line, the app can change your cluster.',
      'With it, the app still shows Secrets your account can read: use an account with limited rights.',
    ],
    tools: [
      { name: 'pods_list', args: '' },
      { name: 'pods_log', args: 'name, namespace' },
      { name: 'events_list', args: '' },
      { name: 'resources_get', args: 'apiVersion, kind, name' },
    ],
    placeholder: '/path/to/kubernetes-mcp.toml',
    source: 'https://github.com/containers/kubernetes-mcp-server',
  },
  {
    id: 'terraform',
    name: 'Terraform Registry',
    category: 'Data & cloud',
    summary: 'Current provider and module documentation from the Terraform Registry.',
    command: 'docker',
    args: ['run', '-i', '--rm', 'hashicorp/terraform-mcp-server', '--toolsets=registry'],
    env: [],
    auth: 'none',
    readOnly: true,
    needs: 'Docker',
    steps: ['Nothing to sign in to: the registry tools read public documentation.'],
    tools: [
      {
        name: 'search_provider_docs',
        args: 'provider_name, provider_namespace, service_slug',
      },
      { name: 'get_provider_details', args: 'provider_doc_id' },
      { name: 'search_modules', args: 'module_query' },
      { name: 'get_latest_provider_version', args: 'namespace, name' },
    ],
    source: 'https://github.com/hashicorp/terraform-mcp-server',
  },
  {
    id: 'home-assistant',
    name: 'Home Assistant',
    category: 'Local',
    summary: 'Read the state of your home and control the devices you expose.',
    command: 'npx',
    args: [
      '-y',
      'mcp-remote',
      'https://YOUR_HOME_ASSISTANT/api/mcp',
      '--header',
      'Authorization:Bearer ${HOME_ASSISTANT_TOKEN}',
    ],
    env: ['HOME_ASSISTANT_TOKEN'],
    auth: 'env',
    readOnly: false,
    needs:
      'Node.js, and Home Assistant with its Model Context Protocol Server integration',
    steps: [
      'Add the Model Context Protocol Server integration and expose only the devices you want.',
      'In your profile, create a long-lived access token and export HOME_ASSISTANT_TOKEN.',
      'Replace YOUR_HOME_ASSISTANT with your server’s address. Older versions name the tool GetLiveContext.',
      'Without https at home, write http:// and the port 8123, and add the argument --allow-http. Then anyone on your network could read the token.',
    ],
    tools: [{ name: 'homeassistant__GetLiveContext', args: '' }],
    placeholder: 'YOUR_HOME_ASSISTANT',
    source: 'https://www.home-assistant.io/integrations/mcp_server/',
  },
  {
    id: 'google-developer',
    name: 'Google Developer Knowledge',
    category: 'Web & research',
    summary: 'Search official guides for Google Cloud, Android, Firebase and the web.',
    command: 'npx',
    args: [
      '-y',
      'mcp-remote',
      'https://developerknowledge.googleapis.com/mcp',
      '--header',
      'X-Goog-Api-Key:${GOOGLE_DEVELOPER_KNOWLEDGE_KEY}',
    ],
    env: ['GOOGLE_DEVELOPER_KNOWLEDGE_KEY'],
    auth: 'env',
    readOnly: true,
    needs: 'Node.js and a Google Developer Knowledge API key',
    steps: [
      'Enable the Developer Knowledge API in Google Cloud and create a key restricted to it.',
      'Export GOOGLE_DEVELOPER_KNOWLEDGE_KEY and restart Orchevia.',
    ],
    tools: [
      { name: 'search_documents', args: 'query' },
      { name: 'get_documents', args: 'names' },
      { name: 'answer_query', args: 'query' },
    ],
    source: 'https://developers.google.com/knowledge/mcp',
  },
  // Checked in January 2027 (v1.5.0).
  {
    id: 'dropbox',
    name: 'Dropbox',
    category: 'Work & docs',
    summary: 'Find, read, save and share your files and folders.',
    command: 'npx',
    args: [
      '-y',
      'mcp-remote',
      'https://mcp.dropbox.com/mcp',
      '3334',
      '--static-oauth-client-info',
      '{"client_id":"${DROPBOX_APP_KEY}","client_secret":"${DROPBOX_APP_SECRET}"}',
    ],
    env: ['DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET'],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js, and a Dropbox app (app key and app secret)',
    steps: [
      'In the Dropbox App Console, create an app with Scoped access and Full Dropbox, and add the redirect URI http://localhost:3334/oauth/callback.',
      'Under Permissions, turn on files.metadata.read, files.content.read, files.content.write, sharing.read, sharing.write, account_info.read, file_requests.read and file_requests.write.',
      'Export the app key and app secret in your shell profile, then restart Orchevia.',
      'The first connection opens Dropbox sign-in in your browser. Dropbox calls this server a beta.',
    ],
    tools: [
      { name: 'Search', args: '' },
      { name: 'ListFolder', args: '' },
      { name: 'GetFileContent', args: '' },
      { name: 'CreateFile', args: '' },
      { name: 'CreateSharedLink', args: '' },
    ],
    source: 'https://help.dropbox.com/integrations/connect-dropbox-mcp-server',
  },
  {
    id: 'fastmail',
    name: 'Fastmail',
    category: 'Work & docs',
    summary:
      'Read your mail, contacts and calendars, and write or send mail if you allow it.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://api.fastmail.com/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: [
      'The first connection opens Fastmail sign-in in your browser. Choose there if it may only read, also write, or also send mail.',
    ],
    tools: [],
    source: 'https://www.fastmail.com/help/articles/15869557281295/',
  },
  {
    id: 'cal-com',
    name: 'Cal.com',
    category: 'Work & docs',
    summary: 'See your bookings and free times, and book, move or cancel a meeting.',
    command: 'npx',
    args: [
      '-y',
      'mcp-remote',
      'https://mcp.cal.com/mcp?toolsets=profile,event-types,bookings,availability,schedules',
    ],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: [
      'The first connection opens Cal.com sign-in in your browser.',
      'The address asks only for the tools for your meetings. Remove ?toolsets= and what follows it to get all of them.',
    ],
    tools: [
      { name: 'get_bookings', args: '' },
      { name: 'get_event_types', args: '' },
      { name: 'get_availability', args: '' },
      { name: 'create_booking', args: '' },
      { name: 'cancel_booking', args: '' },
    ],
    source: 'https://cal.com/docs/mcp-server',
  },
  {
    id: 'ticktick',
    name: 'TickTick',
    category: 'Work & docs',
    summary: 'Find, add and complete tasks, and follow your habits.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.ticktick.com'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: ['The first connection opens TickTick sign-in in your browser.'],
    tools: [
      { name: 'search_task', args: '' },
      { name: 'list_undone_tasks_by_time_query', args: '' },
      { name: 'create_task', args: '' },
      { name: 'complete_task', args: '' },
    ],
    source: 'https://help.ticktick.com/articles/7438129581631995904',
  },
  {
    id: 'readwise',
    name: 'Readwise',
    category: 'Work & docs',
    summary: 'Search your highlights and saved articles, and save new ones.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp2.readwise.io/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: ['The first connection opens Readwise sign-in in your browser.'],
    tools: [
      { name: 'readwise_search_highlights', args: '' },
      { name: 'readwise_get_daily_review', args: '' },
      { name: 'reader_search_documents', args: '' },
      { name: 'reader_create_document', args: '' },
    ],
    source: 'https://readwise.io/mcp',
  },
  {
    id: 'tally',
    name: 'Tally',
    category: 'Work & docs',
    summary: 'Create and change forms, and read their answers.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://api.tally.so/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: [
      'The first connection opens Tally sign-in in your browser.',
      'New forms stay drafts until you ask to publish them. Tally calls this server a beta.',
    ],
    tools: [],
    source: 'https://developers.tally.so/api-reference/mcp',
  },
  {
    id: 'mailchimp',
    name: 'Mailchimp',
    category: 'Business & sales',
    summary: 'Read how your emails did, find contacts, and prepare campaigns.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.mailchimp.com/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: [
      'The first connection opens Mailchimp sign-in in your browser. It may only read until you turn on Write or Send there.',
      'A change first returns a preview, and happens only after a second call that confirms it.',
    ],
    tools: [
      { name: 'mailchimp_get_campaigns', args: '' },
      { name: 'mailchimp_get_reports_id', args: '' },
      { name: 'mailchimp_get_lists', args: '' },
      { name: 'mailchimp_get_search_members', args: '' },
      { name: 'mailchimp_post_campaigns', args: '' },
    ],
    source: 'https://mailchimp.com/developer/mcp/guides/connect',
  },
  {
    id: 'bitly',
    name: 'Bitly',
    category: 'Business & sales',
    summary: 'Make short links and QR codes, and see how often people used them.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://api-ssl.bitly.com/v4/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js',
    steps: ['The first connection opens Bitly sign-in in your browser.'],
    tools: [
      { name: 'bitly_create_short_link', args: 'long_url' },
      { name: 'bitly_create_qr_code', args: '' },
      { name: 'bitly_get_link_analytics', args: 'bitlink_id, dimension' },
      { name: 'bitly_get_groups', args: '' },
    ],
    source: 'https://dev.bitly.com/bitly-mcp/',
  },
  {
    id: 'qonto',
    name: 'Qonto',
    category: 'Business & sales',
    summary:
      'Read your bank transactions and statements, and work with invoices and quotes.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.qonto.com/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js, and a Qonto business account',
    steps: [
      'The first connection opens Qonto sign-in in your browser. Choose the organization there and check what it may do.',
      'Managers and employees can connect only after an owner or admin allows it in Qonto.',
    ],
    tools: [
      { name: 'list_transactions', args: '' },
      { name: 'list_statements', args: '' },
      { name: 'list_client_invoices', args: '' },
      { name: 'list_supplier_invoices', args: '' },
      { name: 'create_client_invoice', args: '' },
    ],
    source: 'https://docs.qonto.com/mcp/overview',
  },
  {
    id: 'mollie',
    name: 'Mollie',
    category: 'Business & sales',
    summary: 'Look up payments, balances and customers, and create payment links.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.mollie.com/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js, and a Mollie account',
    steps: [
      'The first connection opens Mollie sign-in in your browser. Check there what it may do.',
      'It can also charge a saved customer. Put an approval before a step that creates a payment.',
    ],
    tools: [],
    source: 'https://docs.mollie.com/docs/mollie-mcp-server',
  },
  {
    id: 'semrush',
    name: 'Semrush',
    category: 'Business & sales',
    summary: 'See keywords, links and visitors of your website and of others.',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.semrush.com/v2/mcp'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js, and a Semrush plan with API units',
    steps: [
      'The first connection opens Semrush sign-in in your browser.',
      'Each request uses some of the API units of your plan.',
    ],
    tools: [],
    source: 'https://developer.semrush.com/api/v4/semrush-mcp/server-setup/',
  },
  {
    id: 'azure-devops',
    name: 'Azure DevOps',
    category: 'Code & tickets',
    summary: 'Work items, repositories, pull requests, builds and wikis.',
    command: 'npx',
    args: ['-y', '@azure-devops/mcp', 'YOUR_ORGANIZATION'],
    env: [],
    auth: 'oauth',
    readOnly: false,
    needs: 'Node.js 20+',
    placeholder: 'YOUR_ORGANIZATION',
    steps: [
      'Replace YOUR_ORGANIZATION with the name of your Azure DevOps organization.',
      'The first tool call asks you to sign in with the Microsoft account that has access.',
      'For fewer tools, add the arguments -d core work work-items.',
      'Microsoft plans to replace this server by an online one, which only some programs can sign in to today.',
    ],
    tools: [
      { name: 'core_list_projects', args: '' },
      { name: 'wit_work_item', args: '' },
      { name: 'repo_pull_request', args: '' },
    ],
    source: 'https://github.com/microsoft/azure-devops-mcp',
  },
  ...hosted,
];

/** `pkg@latest` → `pkg`, `@scope/pkg@1` → `@scope/pkg`. */
function withoutVersion(arg: string): string {
  return arg.replace(/(.)@[^/@]*$/, '$1');
}

/** The argument that identifies a preset's server: its package, image or URL. */
function presetSignature(preset: McpPreset): string | undefined {
  const found = preset.args.find(
    (arg) =>
      !arg.startsWith('-') &&
      !['run', 'mcp-remote', 'stdio', 'fastmcp'].includes(arg) &&
      !/^[A-Z][A-Z0-9_]*$/.test(arg),
  );
  // An address the person fills in says nothing. The variable of its key does.
  return preset.placeholder !== undefined && found?.includes(preset.placeholder)
    ? preset.args.find((arg) => arg.includes('${'))
    : found;
}

function sameArgs(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((arg, i) => arg.trim() === b[i]?.trim());
}

/** The older setup of `preset` this server still runs unchanged, if any. */
function legacySetup(
  preset: McpPreset,
  server: Pick<McpServerConfig, 'command' | 'args'>,
): LegacyMcpSetup | undefined {
  return preset.legacy?.find(
    (old) => old.command === server.command.trim() && sameArgs(old.args, server.args),
  );
}

/** The older setup a server still runs unchanged, if it matches one. */
export function olderMcpSetup(
  server: Pick<McpServerConfig, 'command' | 'args'>,
): LegacyMcpSetup | undefined {
  for (const preset of MCP_PRESETS) {
    const old = legacySetup(preset, server);
    if (old !== undefined) return old;
  }
  return undefined;
}

/**
 * The preset a saved server came from: the same command and the same package,
 * image or URL, or exactly a setup an earlier Orchevia version saved.
 */
export function matchMcpPreset(
  server: Pick<McpServerConfig, 'command' | 'args'>,
): McpPreset | undefined {
  return MCP_PRESETS.find((preset) => {
    const signature = presetSignature(preset);
    return (
      (preset.command === server.command.trim() &&
        (signature === undefined
          ? preset.args.length === 0
          : server.args.some(
              (arg) => withoutVersion(arg) === withoutVersion(signature),
            ))) ||
      legacySetup(preset, server) !== undefined
    );
  });
}

/** What an app runs: its package, image, host or key variable. Options and folders say nothing. */
function serviceOf(server: Pick<McpServerConfig, 'args'>): string[] {
  return server.args
    .map((arg) => {
      const host = /^https?:\/\/([^/?#]+)/i.exec(arg)?.[1];
      return (host ?? withoutVersion(arg.trim())).toLowerCase();
    })
    .filter(
      (arg) =>
        arg !== '' &&
        !/^(-|\/|~|\.|[a-z]:[\\/])/.test(arg) &&
        !['run', 'mcp', 'mcp-remote', 'stdio', 'fastmcp'].includes(arg),
    );
}

/**
 * Whether two apps may be two accounts of one service: they run the same
 * thing, or share a word in their names.
 */
export function mayBeSameService(a: McpServerConfig, b: McpServerConfig): boolean {
  const [one, two] = [serviceOf(a), serviceOf(b)];
  if (one.some((arg) => two.includes(arg))) return true;
  if (one.length === 0 && two.length === 0 && a.command.trim() === b.command.trim())
    return true;
  const words = (name: string): string[] =>
    name
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(
        (word) => word.length >= 3 && !['mcp', 'server', 'the', 'app'].includes(word),
      );
  const names = words(b.name);
  return words(a.name).some((word) => names.includes(word));
}

/** Each preset already set up, with the names of the saved servers made from it. */
export function presetsInUse(servers: McpServerConfig[]): Map<string, string[]> {
  const used = new Map<string, string[]>();
  for (const server of servers) {
    const preset = matchMcpPreset(server);
    if (preset === undefined) continue;
    used.set(preset.id, [...(used.get(preset.id) ?? []), server.name]);
  }
  return used;
}

/** One change an update makes: the name, or the command with its arguments. */
export interface McpSetupChange {
  what: 'name' | 'command';
  from: string;
  to: string;
}

/** What updating a server made from an older setup changes. */
export interface McpSetupUpdate {
  preset: McpPreset;
  /** The server with the current setup's name and arguments. */
  updated: McpServerConfig;
  changes: McpSetupChange[];
  /** What else the update changes (tool names, sign-in scope), if anything. */
  note?: string;
}

/**
 * The update for a server saved from an earlier version of a setup: the
 * current name when it still has the old one, and the current command and
 * arguments when it still runs the old ones unchanged. Servers the user
 * renamed or changed keep their own name and arguments. `null` when there is
 * nothing to update.
 */
export function mcpSetupUpdate(server: McpServerConfig): McpSetupUpdate | null {
  const preset = matchMcpPreset(server);
  if (preset === undefined) return null;
  const name = server.name.trim();
  const oldName =
    name !== preset.name && (preset.legacy ?? []).some((old) => old.name === name);
  const legacy = legacySetup(preset, server);
  const oldSetup = legacy !== undefined;
  const changes: McpSetupChange[] = [];
  if (oldName) changes.push({ what: 'name', from: name, to: preset.name });
  if (oldSetup) {
    const before = [server.command.trim(), ...server.args].join(' ');
    const after = [preset.command, ...preset.args].join(' ');
    if (before !== after) changes.push({ what: 'command', from: before, to: after });
  }
  if (changes.length === 0) return null;
  return {
    ...(legacy?.note === undefined ? {} : { note: legacy.note }),
    preset,
    updated: {
      ...server,
      name: oldName ? preset.name : server.name,
      command: oldSetup ? preset.command : server.command,
      args: oldSetup ? [...preset.args] : [...server.args],
    },
    changes,
  };
}

/** How to give a preset's variables to Orchevia, as lines to copy. Apps opened
 * from the Dock or from an app menu do not read what a terminal reads. */
export function mcpEnvSnippet(preset: McpPreset, system: System = 'linux'): string {
  const names = [...preset.env, ...(preset.envOptional ?? [])];
  if (names.length === 0) return '';
  const how = {
    windows: 'run in PowerShell, then restart Orchevia.',
    macos:
      'run in Terminal, then quit and reopen Orchevia. Repeat it after you restart the Mac.',
    linux: 'add to ~/.profile, then sign out and in again.',
  }[system];
  const set = (name: string): string =>
    ({
      windows: `setx ${name} "…"`,
      macos: `launchctl setenv ${name} "…"`,
      linux: `export ${name}="…"`,
    })[system];
  return [
    `# ${preset.name}: ${how}`,
    ...(preset.envAnyOf === true ? ['# Set one of these:'] : []),
    ...preset.env.map(set),
    ...(preset.envOptional ?? []).map((name) => `# ${set(name)}  (optional)`),
  ].join('\n');
}

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
  /** The app says that this tool changes nothing. Nobody checked that. */
  saysReadsOnly?: boolean;
}

/** One tool of an app as Orchevia remembers it (Rust `KnownTool`). */
export interface KnownTool {
  name: string;
  about?: string;
  required?: string[];
  /** The app says so, and it may be wrong. */
  saysReadsOnly?: boolean;
}

/** What an app could do when it last showed its tools (Rust `RememberedTools`). */
export interface RememberedTools {
  tools: KnownTool[];
  checkedAt: string;
}

/** One line of an MCP server check. Mirrors `McpCheckItem`. */
export interface McpCheckItem {
  id: 'found' | 'started' | 'listed' | 'required';
  label: string;
  status: 'passed' | 'warning' | 'failed' | 'skipped';
  detail: string;
  hint?: string;
}

/**
 * A check of one MCP server, run only on request: found, started, tools
 * listed, and the tools saved workflows use. Never calls a tool.
 */
export interface McpCheckReport {
  serverId: string;
  serverName: string;
  status: McpCheckItem['status'];
  items: McpCheckItem[];
  tools: McpToolInfo[];
  durationMs: number;
}

export const MCP_CHECK_LABELS: Record<McpCheckItem['id'], string> = {
  found: 'Program found',
  started: 'Starts and completes the MCP handshake',
  listed: 'Lists its tools',
  required: 'Has the tools your workflows use',
};

export interface GitHubState {
  installed: boolean;
  authenticated: boolean;
  user?: string;
  version?: string;
}

export function newMcpId(): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `mcp-${Date.now().toString(36)}${rand}`;
}

/** Mirror of Rust `McpServerConfig::validate`, word for word. */
export function validateMcpServer(server: McpServerConfig): string[] {
  const errors: string[] = [];
  if (server.id.trim() === '') errors.push('MCP server id must not be empty.');
  if (server.name.trim() === '') errors.push('MCP server name must not be empty.');
  if (server.command.trim() === '') errors.push('MCP server command must not be empty.');
  for (const arg of server.args) {
    if (arg.includes('\0') || arg.includes('\n')) {
      errors.push(`MCP arg '${arg}' contains invalid characters.`);
    }
  }
  return errors;
}
