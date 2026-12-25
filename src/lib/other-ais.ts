/**
 * Other AIs that start workflows of this app (`orchevia mcp`). The rules are in
 * `other_ais.rs`; this is what the screens show and copy.
 */
import type { Touch, TouchLabel } from './touch';

/** Another AI started the run. Mirrors `StartedBy`. */
export interface StartedByAi {
  /** What it calls itself. Nobody checks that. */
  app: string;
  start: string;
  /** The inputs that it filled in. */
  given?: string[];
  /** The runs that it works for itself. */
  inside?: string[];
}

/** Mirrors `Tool`. */
export interface AiTool {
  workflowId: string;
  on: boolean;
  /** What other AIs call it, while it is on. */
  tool?: string;
  reach: TouchLabel;
  /** Why it cannot be switched on. */
  whyNot?: string;
  /** Personal data is hidden in what the other AI gets. */
  hides: boolean;
}

/** Mirrors `Program`. */
export interface AiProgram {
  path?: string;
  system: string;
  /** Why the path will be another one soon. */
  moves?: string;
}

/** Mirrors `Overview`. */
export interface OtherAis {
  tools: AiTool[];
  perDay: number;
  today: number;
  program: AiProgram;
}

/** The kind of the messages in the Inbox. */
export const OTHER_AIS_KIND = 'other-ais';
export const MOST_PER_DAY = 500;

/** Something that a workflow sends or changes. */
export const isDeed = ({ group }: Touch): boolean =>
  group === 'sends' || group === 'changes';

/** What another AI can make happen before the person sees it. A message in
 * their own Inbox is only how they see it. */
export const unasked = (reach: TouchLabel): Touch[] =>
  reach.touches.filter(
    (touch) =>
      isDeed(touch) &&
      !touch.asks &&
      !(touch.what === 'Writes to' && touch.where.every((one) => one === 'your Inbox')),
  );

/** Text for one app: what to paste, and where. */
export interface AppSetup {
  id: string;
  name: string;
  /** What to do before and after. */
  before: string;
  text: string;
  after: string;
}

/** One word of a command line, as a shell reads it. */
function word(text: string, system: string): string {
  if (/^[\w@%+=:,./-]+$/.test(text)) return text;
  return system === 'windows' ? `"${text}"` : `'${text.replaceAll("'", "'\\''")}'`;
}

/** A file in the home folder, as people find it on this system. */
const home = (path: string, system: string): string =>
  system === 'windows' ? `%USERPROFILE%\\${path.replaceAll('/', '\\')}` : `~/${path}`;

const json = (server: Record<string, unknown>): string =>
  JSON.stringify({ mcpServers: { orchevia: server } }, null, 2);

const ADD =
  'If the file has an “mcpServers” part already, add only the “orchevia” part inside it.';

/**
 * What to paste for each app, with the path of this installation. The formats
 * are those of the documentation of each app, read in December 2026.
 */
export function appSetups({ path, system }: AiProgram): AppSetup[] {
  if (path === undefined) return [];
  const program = word(path, system);
  const args = ['mcp'];
  return [
    {
      id: 'claude-desktop',
      name: 'Claude Desktop',
      before: `In Claude Desktop, open Settings, then Developer, and choose Edit Config. Paste this into the file that opens. ${ADD}`,
      text: json({ command: path, args }),
      after: 'Then quit Claude Desktop completely and open it again.',
    },
    {
      id: 'claude-code',
      name: 'Claude Code',
      before: 'Run this once in a terminal. It then works in all your projects.',
      text: `claude mcp add --scope user --transport stdio orchevia -- ${program} mcp`,
      after: 'In Claude Code, /mcp shows whether it is connected.',
    },
    {
      id: 'codex',
      name: 'Codex',
      before: `Add this at the end of the file ${home('.codex/config.toml', system)}.`,
      // Codex passes only what is named here, and the note tells a loop.
      text: [
        '[mcp_servers.orchevia]',
        `command = ${JSON.stringify(path)}`,
        'args = ["mcp"]',
        'env_vars = ["ORCHEVIA_RUN"]',
      ].join('\n'),
      after: 'Then start Codex again.',
    },
    {
      id: 'cursor',
      name: 'Cursor',
      before: `Paste this into the file ${home('.cursor/mcp.json', system)}. Make the file if it is not there. ${ADD}`,
      text: json({ type: 'stdio', command: path, args }),
      after: 'Then start Cursor again.',
    },
    {
      id: 'vscode',
      name: 'VS Code',
      before: `Paste this into the file ${home('.copilot/mcp-config.json', system)}. Make the file if it is not there. ${ADD}`,
      text: json({ type: 'stdio', command: path, args, tools: ['*'] }),
      after: 'Then start VS Code again. This is for Copilot in VS Code.',
    },
    {
      id: 'gemini-cli',
      name: 'Gemini CLI',
      before: 'Run this once in a terminal. It then works in all your projects.',
      text: `gemini mcp add --scope user orchevia ${program} mcp`,
      after: 'In Gemini CLI, /mcp shows whether it is connected.',
    },
    {
      id: 'other',
      name: 'Another app',
      before:
        'In the settings of the other app, add a local MCP server (also called “stdio”) that runs this command:',
      text: `${program} mcp`,
      after:
        'If it asks for the program and its arguments apart, “mcp” is the only argument.',
    },
  ];
}
