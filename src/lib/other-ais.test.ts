import { beforeEach, describe, expect, it } from 'vitest';
import * as backendModule from './backend';
import { toolName } from './mock-other-ais';
import { appSetups, OTHER_AIS_KIND, unasked, type AiTool } from './other-ais';
import { withPrivacy } from './private-mode';
import { createEmptyWorkflow, type NodeConfig, type Workflow } from './workflow';

const setup = (id: string, path: string, system = 'linux'): string => {
  const found = appSetups({ path, system }).find((one) => one.id === id);
  if (found === undefined) throw new Error(`no ${id}`);
  return found.text;
};

describe('the text for other apps', () => {
  it('is what each of them reads', () => {
    const path = '/usr/bin/orchevia';
    const server = { command: path, args: ['mcp'] };
    const parsed = (id: string): unknown =>
      (JSON.parse(setup(id, path)) as { mcpServers: { orchevia: unknown } }).mcpServers
        .orchevia;
    expect(parsed('claude-desktop')).toEqual(server);
    expect(parsed('cursor')).toEqual({ type: 'stdio', ...server });
    expect(parsed('vscode')).toEqual({ type: 'stdio', ...server, tools: ['*'] });
    expect(setup('claude-code', path)).toBe(
      'claude mcp add --scope user --transport stdio orchevia -- /usr/bin/orchevia mcp',
    );
    expect(setup('gemini-cli', path)).toBe(
      'gemini mcp add --scope user orchevia /usr/bin/orchevia mcp',
    );
    expect(setup('codex', path)).toBe(
      '[mcp_servers.orchevia]\ncommand = "/usr/bin/orchevia"\nargs = ["mcp"]\nenv_vars = ["ORCHEVIA_RUN"]',
    );
    expect(setup('other', path)).toBe('/usr/bin/orchevia mcp');
  });

  it('keeps a path in one piece on every system', () => {
    const mac = '/Applications/My Apps/Orchevia.app/Contents/MacOS/orchevia';
    expect(setup('other', mac, 'macos')).toBe(`'${mac}' mcp`);
    expect(setup('other', "/home/ada/ada's/o.AppImage")).toBe(
      `'/home/ada/ada'\\''s/o.AppImage' mcp`,
    );
    expect(setup('claude-code', '/home/ada/$(date)/o')).toContain(
      "'/home/ada/$(date)/o'",
    );
    const windows = 'C:\\Users\\Ada L\\AppData\\Local\\Orchevia\\orchevia.exe';
    expect(setup('other', windows, 'windows')).toBe(`"${windows}" mcp`);
    expect(JSON.parse(setup('claude-desktop', windows, 'windows'))).toMatchObject({
      mcpServers: { orchevia: { command: windows } },
    });
    // In TOML and JSON a `\` stands twice.
    expect(setup('codex', windows, 'windows')).toContain('"C:\\\\Users\\\\Ada L');
    const [, , codex] = appSetups({ path: windows, system: 'windows' });
    expect(codex?.before).toContain('%USERPROFILE%\\.codex\\config.toml');
  });

  it('is not there without a path', () => {
    expect(appSetups({ system: 'linux' })).toEqual([]);
  });
});

describe('the name of a tool', () => {
  it('is the one of the engine', () => {
    const free = (name: string): string => toolName(name, 'one', []);
    expect(free('Weekly report')).toBe('weekly_report');
    expect(free('  Früh- & Spätschicht (2)! ')).toBe('fruh_spatschicht_2');
    expect(free('Žluťoučký kůň')).toBe('zlutoucky_kun');
    expect(free('Straße')).toBe('strasse');
    expect(free('2026 numbers')).toBe('workflow_2026_numbers');
    expect(free('very long name '.repeat(9)).length).toBeLessThanOrEqual(40);
    expect(free('週報')).toMatch(/^workflow_[0-9a-f]{4}$/);
    expect(toolName('Report', 'one', ['report'])).toMatch(/^report_[0-9a-f]{4}$/);
  });
});

describe('what the person lets other AIs start', () => {
  let backend: ReturnType<typeof backendModule.__setMockBackendForTests>;

  beforeEach(() => {
    localStorage.clear();
    backend = backendModule.__setMockBackendForTests();
  });

  const doing = (name: string, ...steps: NodeConfig[]): Workflow => {
    const workflow = createEmptyWorkflow(name);
    for (const [i, config] of steps.entries())
      workflow.nodes.push({
        id: `s${String(i)}`,
        type: config.executable === undefined ? 'message' : 'command',
        label: `Step ${String(i)}`,
        position: { x: 0, y: 0 },
        config,
      });
    return workflow;
  };
  const toolOf = async ({ id }: Workflow): Promise<AiTool | undefined> =>
    (await backend.otherAis()).tools.find((tool) => tool.workflowId === id);
  const toService = { message: 'Hello', sendTo: 'team' };

  it('is nothing at first, and stays with the name of the workflow', async () => {
    const workflow = doing('Weekly report', { message: 'Done', sendTo: 'inbox' });
    await backend.saveWorkflow(workflow);
    expect(await toolOf(workflow)).toMatchObject({ on: false, hides: false });
    await backend.switchOtherAi(workflow.id, true);
    expect(await toolOf(workflow)).toMatchObject({ on: true, tool: 'weekly_report' });
    await backend.saveWorkflow({ ...workflow, name: 'Monday report' });
    expect(await toolOf(workflow)).toMatchObject({ on: true, tool: 'monday_report' });
    await backend.switchOtherAi(workflow.id, false);
    expect((await toolOf(workflow))?.on).toBe(false);
    await expect(backend.switchOtherAi('gone', true)).rejects.toThrow(/no longer/);
  });

  it('goes off when the workflow can send something new, and the Inbox says it', async () => {
    const workflow = doing('Weekly report', { message: 'Done', sendTo: 'inbox' });
    await backend.saveWorkflow(workflow);
    await backend.switchOtherAi(workflow.id, true);
    // Other words are no reason.
    await backend.saveWorkflow(
      doingAgain(workflow, { message: 'All done', sendTo: 'inbox' }),
    );
    expect((await toolOf(workflow))?.on).toBe(true);
    await backend.saveWorkflow(doingAgain(workflow, toService));
    const [message, ...more] = await backend.listNotifications();
    expect(more).toEqual([]);
    expect(message?.kind).toBe(OTHER_AIS_KIND);
    expect(message?.title).toBe('Other AIs can no longer start “Weekly report”');
    expect(message?.body).toMatch(/New since you allowed it: Sends messages to/);
    expect((await toolOf(workflow))?.on).toBe(false);
  });

  it('is never something that has to stay on this computer', async () => {
    const workflow = withPrivacy(doing('Diary', { message: 'Done', sendTo: 'inbox' }), {
      mayLeave: 'local',
    });
    await backend.saveWorkflow(workflow);
    expect((await toolOf(workflow))?.whyNot).toMatch(/may leave this computer/);
    await expect(backend.switchOtherAi(workflow.id, true)).rejects.toThrow(
      /may leave this computer/,
    );
  });

  it('is never a workflow that runs an answer as a command', async () => {
    const run = (args: string[]): Workflow => ({
      ...doing('Search', { executable: 'sh', args }),
      inputs: [{ name: 'word' }],
    });
    const risky = run(['-c', 'grep {{input.word}} notes.txt']);
    await backend.saveWorkflow(risky);
    await expect(backend.switchOtherAi(risky.id, true)).rejects.toThrow(
      /“Step 0” puts an answer from the start into a script/,
    );
    const safe = run(['-c', 'grep -- "$1" notes.txt', 'sh', '{{input.word}}']);
    await backend.saveWorkflow(safe);
    expect((await toolOf(safe))?.whyNot).toBeUndefined();
  });

  it('counts what happens without a question first', async () => {
    const workflow = doing('Tell the team', toService);
    await backend.saveWorkflow(workflow);
    const tool = await toolOf(workflow);
    expect(tool && unasked(tool.reach)).toHaveLength(1);
    // The person's own Inbox is where they see it.
    const quiet = doing('Remind me', { message: 'Water the plants', sendTo: 'inbox' });
    await backend.saveWorkflow(quiet);
    const own = await toolOf(quiet);
    expect(own && unasked(own.reach)).toEqual([]);
  });

  it('keeps the limit for a day', async () => {
    expect((await backend.otherAis()).perDay).toBe(20);
    expect((await backend.saveOtherAiLimit(5)).perDay).toBe(5);
    for (const wrong of [0, 501, 2.5, Number.NaN])
      await expect(backend.saveOtherAiLimit(wrong)).rejects.toThrow(/from 1 to 500/);
    expect((await backend.otherAis()).perDay).toBe(5);
  });
});

/** The same workflow with another first step. */
function doingAgain(workflow: Workflow, config: NodeConfig): Workflow {
  return {
    ...workflow,
    nodes: workflow.nodes.map((node) => (node.id === 's0' ? { ...node, config } : node)),
  };
}
