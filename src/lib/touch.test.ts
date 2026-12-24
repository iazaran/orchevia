import { describe, expect, it } from 'vitest';
import { createDefaultProfile, type AgentProfile } from './agents';
import { newConnection, aiService } from './ai-services';
import {
  touchLabel,
  touchLine,
  touchSentence,
  withRoles,
  type TouchNames,
} from './touch';
import { CURRENT_SCHEMA_VERSION, type NodeConfig, type Workflow } from './workflow';

type Step = [id: string, type: Workflow['nodes'][number]['type'], config?: NodeConfig];

/** Steps one after the other, between a start and an end. */
function chain(id: string, ...steps: Step[]): Workflow {
  const all: Step[] = [['start', 'start'], ...steps, ['end', 'end']];
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    id,
    name: id,
    nodes: all.map(([node, type, config]) => ({
      id: node,
      type,
      position: { x: 0, y: 0 },
      config: config ?? {},
    })),
    edges: all.slice(1).map(([node], index) => ({
      id: `e${String(index)}`,
      source: all[index]?.[0] ?? '',
      target: node,
    })),
  };
}

const profile = (id: string, more: Partial<AgentProfile> = {}): AgentProfile => ({
  ...createDefaultProfile('claude'),
  id,
  name: id,
  permissionLevel: 'cliSettings',
  ...more,
});
const names = (more: Partial<TouchNames> = {}): TouchNames => ({
  profiles: [profile('claude')],
  lookup: () => undefined,
  ...more,
});

describe('what a workflow can touch', () => {
  it('names what it sends, changes and reads, and what waits for a yes', () => {
    const workflow = chain(
      'news',
      ['get', 'http', { http: { url: 'https://www.example.com/news' } }],
      ['write', 'agent', { agentProfileId: 'claude', workingDir: '/home/me/letters' }],
      ['ask', 'approval'],
      [
        'post',
        'http',
        {
          http: {
            url: 'https://api.shop.test/items',
            method: 'post',
            auth: { type: 'bearer', key: 'Shop' },
          },
        },
      ],
      ['tell', 'message', { message: 'Done', sendTo: 'team' }],
    );
    const label = touchLabel(
      workflow,
      names({
        channels: [
          { id: 'team', kind: 'slack', name: 'Team', enabled: true, target: 'slack.com' },
        ],
      }),
    );
    expect(label).toEqual({
      keys: ['Shop'],
      touches: [
        { group: 'sends', what: 'Sends data to', where: ['api.shop.test'], asks: true },
        { group: 'sends', what: 'Sends messages to', where: ['Team'], asks: true },
        {
          group: 'changes',
          what: 'Can change files in',
          where: ['letters'],
          asks: false,
        },
        {
          group: 'reads',
          what: 'Reads from the web',
          where: ['example.com'],
          asks: false,
        },
        {
          group: 'thinks',
          what: 'Gives texts to an AI',
          where: ['Claude Code'],
          asks: false,
        },
      ],
    });
    expect(touchLine(label)).toBe(
      'Sends something out only after your yes · changes something on this computer · Claude Code reads along',
    );
    expect(touchSentence(touchLabel(workflow, names(), 'ask'))).toBe(
      'sends data to api.shop.test; sends messages to a service that you choose.',
    );
  });

  it('is on the safe side with a way around the approval and with steps nobody reaches', () => {
    const workflow = chain(
      'w',
      ['ask', 'approval'],
      ['send', 'message', { message: 'Hi' }],
    );
    const asks = (one: Workflow): boolean | undefined =>
      touchLabel(one, names()).touches[0]?.asks;
    expect(asks(workflow)).toBe(true);
    expect(
      asks({
        ...workflow,
        edges: [...workflow.edges, { id: 'around', source: 'start', target: 'send' }],
      }),
    ).toBe(false);
    expect(asks({ ...workflow, edges: workflow.edges.slice(0, 1) })).toBe(false);
  });

  it('counts the workflows it runs, which can also run each other', () => {
    const send = chain(
      'send',
      ['tell', 'message', { message: 'Hi', sendTo: 'inbox' }],
      ['back', 'workflow', { workflowId: 'first' }],
    );
    const first = chain(
      'first',
      ['ask', 'approval'],
      ['run', 'workflow', { workflowId: 'send' }],
    );
    const label = touchLabel(
      first,
      names({ lookup: (id) => (id === 'send' ? send : first) }),
    );
    expect(label.touches).toEqual([
      { group: 'changes', what: 'Writes to', where: ['your Inbox'], asks: true },
    ]);
  });

  it('knows what each AI may do', () => {
    const agent = (id: string): Workflow =>
      chain('w', ['a', 'agent', { agentProfileId: id, prompt: 'Go' }]);
    const service = aiService('ollama');
    const what = (one: AgentProfile): string[] =>
      touchLabel(
        agent(one.id),
        names({ profiles: [one], servers: [{ id: 'n', name: 'Notion' } as never] }),
      ).touches.map((touch) => `${touch.what} ${touch.where.join(', ')}`);
    expect(what(profile('full', { permissionLevel: 'fullAccess' }))).toContain(
      'Can do anything on this computer through Claude Code',
    );
    expect(what(profile('chrome', { browser: true }))).toContain(
      'Uses your browser and the sites you are signed in to Claude Code',
    );
    expect(
      what(
        profile('tools', {
          permissionLevel: 'allowedTools',
          allowedTools: ['Read', 'mcp__linear__list_issues'],
        }),
      ),
    ).toContain('Can use your apps linear');
    if (service === undefined) throw new Error('no Ollama');
    const local = profile('local', {
      adapter: 'direct',
      connection: { ...newConnection(service), files: 'read', web: true, apps: ['n'] },
    });
    const far = { ...local.connection, address: 'https://ai.example.com/v1' };
    expect(what({ ...local, connection: far } as AgentProfile)).toContain(
      'Gives texts to an AI Ollama (ai.example.com)',
    );
    expect(what(local)).toEqual([
      'Can use your apps Notion',
      'Reads files in the folder of the run',
      'Searches and reads the web Ollama',
      'Asks an AI on this computer Ollama',
    ]);
  });

  it('believes the address, not the name in a file, and sees texts in an address', () => {
    const http = {
      url: 'https://other.example/?q={{node.a.output}}',
      from: { source: 'x', action: 'y', service: 'Notion', name: 'Search' },
    };
    const label = touchLabel(chain('w', ['a', 'http', { http }]), names());
    expect(label.touches).toEqual([
      {
        group: 'sends',
        what: 'Asks, with texts of this run,',
        where: ['other.example'],
        asks: false,
      },
    ]);
  });

  it('names nothing it does not know, and uses the chosen AI of a template', () => {
    const template = chain('t', ['a', 'agent', { agentRole: 'research', prompt: 'Go' }]);
    expect(touchLabel(template, names()).touches[1]?.where).toEqual([
      'the one you choose',
    ]);
    const chosen = withRoles(template, { research: 'claude' });
    expect(touchLabel(chosen, names()).touches[1]?.where).toEqual(['Claude Code']);
    const nothing = touchLabel(chain('empty'), names());
    expect(touchLine(nothing)).toBe('It touches nothing');
    expect(touchSentence(nothing)).toMatch(/Nothing is sent or changed/);
    const reads = chain('r', ['g', 'git', { gitOp: { op: 'status' } }]);
    expect(touchLine(touchLabel(reads, names()))).toBe('It only reads');
  });
});
