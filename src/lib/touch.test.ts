import { describe, expect, it } from 'vitest';
import { createDefaultProfile, type AgentProfile } from './agents';
import { newConnection, aiService } from './ai-services';
import { withPrivacy, type Privacy } from './private-mode';
import {
  touchesAfter,
  touchLabel,
  touchLine,
  touchSentence,
  withRoles,
  type TouchNames,
  type Waiting,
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
  it('tells what may leave this computer, and the steps that this refuses', () => {
    const steps = chain(
      'news',
      ['write', 'agent', { agentProfileId: 'claude' }],
      ['post', 'message', { message: 'Done', sendTo: 'team' }],
      ['note', 'message', { message: 'Done', sendTo: 'inbox' }],
    );
    const label = (own?: Privacy, privacy?: Privacy): unknown[] => {
      const found = touchLabel(
        withPrivacy(steps, own),
        names({ ...(privacy && { privacy }) }),
      );
      return [found.privacy?.mayLeave, found.refused];
    };
    expect(label()).toEqual(['everything', []]);
    expect(label({ mayLeave: 'hide' })).toEqual(['hide', ['write']]);
    expect(label({ mayLeave: 'hide', openFiles: true })).toEqual(['hide', []]);
    expect(label({ mayLeave: 'local' })).toEqual(['local', ['write', 'post']]);
    expect(label(undefined, { mayLeave: 'local' })).toEqual(['local', ['write', 'post']]);
    expect(label({ mayLeave: 'everything' }, { mayLeave: 'local' })).toEqual([
      'everything',
      [],
    ]);
  });

  it('looks at the steps of the workflows that it runs with the stricter choice', () => {
    const below = chain('below', ['write', 'agent', { agentProfileId: 'claude' }]);
    const top = chain('top', ['run', 'workflow', { workflowId: 'below' }]);
    const label = touchLabel(
      withPrivacy(top, { mayLeave: 'local' }),
      names({ lookup: (id) => (id === 'below' ? below : undefined) }),
    );
    expect(label.refused).toEqual(['write']);
  });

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
      privacy: { mayLeave: 'everything' },
      refused: [],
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
      'Sends something out only after your yes · changes something on this computer · Claude Code reads the texts',
    );
    expect(touchSentence(touchesAfter([{ workflow, after: 'ask' }], names()))).toBe(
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

  it('says where a message goes as the computer reads it', () => {
    const to = (sendTo: string): string[] | undefined =>
      touchLabel(chain('w', ['send', 'message', { message: 'Hi', sendTo }]), names())
        .touches[0]?.where;
    expect(to(' ')).toEqual(['where you get your alerts']);
    expect(to(' inbox ')).toEqual(['your Inbox']);
    expect(to('gone')).toEqual(['a service that you choose']);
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

  it('names the AIs that check an answer, which only get the texts', () => {
    const service = aiService('ollama');
    if (service === undefined) throw new Error('no Ollama');
    const profiles = [
      profile('claude', { permissionLevel: 'cliSettings' }),
      profile('codex', { adapter: 'codex', permissionLevel: 'fullAccess' }),
      profile('local', { adapter: 'direct', connection: newConnection(service) }),
    ];
    const step: NodeConfig = { agentProfileId: 'claude', prompt: 'Go' };
    const alone = touchLabel(chain('w', ['a', 'agent', step]), names({ profiles }));
    const by = ['codex', 'local', 'gone'];
    const checked = chain('w', ['a', 'agent', { ...step, secondOpinion: { by } }]);
    const label = touchLabel(checked, names({ profiles }));
    const what = label.touches.map((one) => `${one.what} ${one.where.join(', ')}`);
    expect(what).toContain('Gives texts to an AI Claude Code, Codex');
    expect(what).toContain('Asks an AI on this computer Ollama');
    expect(what).toContain('Asks an AI the one you choose');
    // Codex may do everything elsewhere, but not here.
    expect(what.join()).not.toContain('Can do anything');
    expect(label.touches.length).toBe(alone.touches.length + 2);
  });

  it('counts what the second choice of an AI can touch', () => {
    const profiles = [
      profile('claude', { permissionLevel: 'cliSettings', secondChoice: 'codex' }),
      profile('codex', {
        adapter: 'codex',
        permissionLevel: 'fullAccess',
        secondChoice: 'third',
      }),
      profile('third', { adapter: 'gemini' }),
    ];
    const step: NodeConfig = { agentProfileId: 'claude', prompt: 'Go' };
    const label = touchLabel(chain('w', ['a', 'agent', step]), names({ profiles }));
    const what = label.touches.map((one) => `${one.what} ${one.where.join(', ')}`);
    expect(what).toContain('Gives texts to an AI Claude Code, Codex');
    expect(what.join()).toContain('Can do anything on this computer');
    expect(what.join()).not.toContain('Gemini');
  });

  it('names the files and the mailbox that a check of facts reads', () => {
    const workflow = chain('guests', [
      'check',
      'data',
      {
        data: {
          source: 'Welcome, Noor.',
          changes: [
            {
              op: 'check',
              about: 'Noor',
              sources: [
                { name: 'Note', text: 'Noor, check-in 15:00' },
                { name: 'Rules', from: 'file', text: '~/Hotel/rules.txt' },
                { name: 'Bookings', from: 'folder', text: '~/Hotel/bookings' },
                { name: 'Mails', from: 'mail' },
              ],
            },
          ],
        },
      },
    ]);
    const { touches } = touchLabel(workflow, names());
    expect(touches.map(({ group, what, where }) => [group, what, where])).toEqual([
      ['reads', 'Reads the file', ['~/Hotel/rules.txt']],
      ['reads', 'Reads the files of', ['~/Hotel/bookings']],
      ['reads', 'Reads mails in', ['the mailbox that starts this workflow']],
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
        what: 'Opens, with texts of this run in it,',
        where: ['other.example'],
        asks: false,
      },
    ]);
  });

  it('knows an address that the person gives from one that a run makes', () => {
    const page = (url: string, query?: { name: string; value: string }[]): Workflow =>
      chain('page', ['a', 'http', { http: { url, ...(query && { query }) } }]);
    const groups = (workflow: Workflow, below?: Workflow): string[] =>
      touchLabel(workflow, {
        ...names(),
        lookup: (id) => (id === below?.id ? below : undefined),
      }).touches.map(({ group, where }) => `${group}: ${where.join()}`);
    expect(groups(page('{{input.site}}'))).toEqual([
      'reads: the address it is started with',
    ]);
    // Another workflow can put anything into it.
    expect(
      groups(
        chain('top', ['b', 'workflow', { workflowId: 'page' }]),
        page('{{input.site}}'),
      ),
    ).toEqual(['sends: an address from this run']);
    expect(groups(page('{{node.a.output}}'))).toEqual([
      'sends: an address from this run',
    ]);
    expect(groups(page('{{input.site}}?q={{node.a.output}}'))).toEqual([
      'sends: an address from this run',
    ]);
    expect(
      groups(page('{{input.site}}', [{ name: 'q', value: '{{node.a.output}}' }])),
    ).toEqual(['sends: an address from this run']);
  });

  it('does not believe a workflow that says it only reads', () => {
    const post = {
      http: { url: 'https://api.shop.test/orders', method: 'post' as const },
      onlyReads: true,
    };
    const push = { executable: 'git', args: ['push'], onlyReads: true };
    const label = touchLabel(chain('w', ['a', 'http', post], ['b', 'command', push]), {
      ...names(),
    });
    expect(label.touches.map(({ group, what }) => [group, what])).toEqual([
      ['sends', 'Should only read, but can send to'],
      ['sends', 'Publishes with'],
      ['changes', 'Should only read, but can change things with'],
    ]);
    expect(touchLine(label)).not.toMatch(/only reads/);
  });

  it('says when it cannot look into a workflow that it runs', () => {
    const label = touchLabel(
      chain('w', ['a', 'workflow', { workflowId: 'gone' }]),
      names(),
    );
    expect(label.touches).toEqual([
      {
        group: 'sends',
        what: 'Can do anything through',
        where: ['a workflow that is not here'],
        asks: false,
      },
    ]);
  });

  it('names the folder that the AI really works in', () => {
    const folder = (more: Partial<AgentProfile>): string[] | undefined =>
      touchLabel(
        {
          ...chain('w', ['a', 'agent', { agentProfileId: 'claude', prompt: 'Go' }]),
          defaults: { repoDir: '/home/me/sandbox' },
        },
        names({ profiles: [profile('claude', more)] }),
      ).touches.find((touch) => touch.group === 'changes')?.where;
    expect(folder({})).toEqual(['sandbox']);
    expect(folder({ workingDirMode: 'profile', workingDir: '/srv/production' })).toEqual([
      'production',
    ]);
    expect(folder({ workingDirMode: 'inherit' })).toEqual([
      'the folder that Orchevia started in',
    ]);
  });

  describe('after a yes', () => {
    const tell = (id: string, to: string): Step => [
      id,
      'http',
      { http: { url: `https://${to}`, method: 'post' } },
    ];
    const child = chain(
      'child',
      tell('a', 'a.test'),
      ['ask', 'approval'],
      tell('b', 'b.test'),
    );
    const where = (waiting: Waiting[], more: Partial<TouchNames> = {}): string[] =>
      touchesAfter(waiting, names(more)).touches.flatMap((touch) => touch.where);

    it('goes through an approval that goes on by itself', () => {
      const workflow = chain(
        'w',
        ['first', 'approval'],
        ['second', 'approval'],
        tell('send', 'x.test'),
      );
      const waiting = [{ workflow, after: 'first' }];
      expect(where(waiting)).toEqual([]);
      const passes = (id: string, node: string): boolean =>
        id === 'w' && node === 'second';
      expect(where(waiting, { passes })).toEqual(['x.test']);
      expect(touchLabel(workflow, names({ passes })).touches[0]?.asks).toBe(true);
      const both = names({ passes: () => true });
      expect(touchLabel(workflow, both).touches[0]?.asks).toBe(false);
    });

    it('counts the runs above, and the next items of a list', () => {
      const above = chain(
        'top',
        ['list', 'workflow', { workflowId: 'child', forEach: 'x\ny' }],
        tell('c', 'c.test'),
      );
      const lookup = (): Workflow => child;
      const inside = { workflow: child, after: 'ask' };
      const top = { workflow: above, after: 'list' };
      expect(where([inside, top], { lookup })).toEqual(['b.test', 'c.test']);
      // The next item asks again, so what comes after the list still waits.
      const next = [inside, { ...top, more: true }];
      expect(where(next, { lookup })).toEqual(['b.test', 'a.test']);
      const all = { lookup, passes: () => true };
      expect(where(next, all)).toEqual(['b.test', 'a.test', 'c.test']);
    });

    it('stops where the workflow that it runs asks', () => {
      const workflow = chain(
        'top',
        ['ask', 'approval'],
        ['call', 'workflow', { workflowId: 'child' }],
        tell('c', 'c.test'),
      );
      const lookup = (): Workflow => child;
      const waiting = [{ workflow, after: 'ask' }];
      expect(where(waiting, { lookup })).toEqual(['a.test']);
      const passes = (id: string): boolean => id === 'child';
      expect(where(waiting, { lookup, passes })).toEqual(['a.test', 'b.test', 'c.test']);
      // It can fail before it asks, and an empty list asks nobody.
      const failed = {
        ...workflow,
        edges: [
          ...workflow.edges,
          { id: 'f', source: 'call', target: 'c', label: 'failure' },
        ],
      };
      expect(where([{ workflow: failed, after: 'ask' }], { lookup })).toEqual([
        'a.test',
        'c.test',
      ]);
      const call = workflow.nodes.find((node) => node.id === 'call');
      if (call) call.config.forEach = '{{node.x.output}}';
      expect(where(waiting, { lookup })).toEqual(['a.test', 'c.test']);
    });

    it('knows that a condition can fail too, and what the run above does then', () => {
      const below = chain(
        'b',
        ['ask', 'approval'],
        [
          'big',
          'condition',
          {
            condition: {
              logic: 'and',
              clauses: [{ left: 'input.price', op: 'greater', right: '5' }],
            },
          },
        ],
      );
      below.edges = below.edges.flatMap((edge) =>
        edge.source === 'big'
          ? ['true', 'false'].map((label) => ({ ...edge, id: label, label }))
          : [edge],
      );
      const top = chain('t', ['call', 'workflow', { workflowId: 'b' }]);
      top.nodes.push(...chain('x', tell('f', 'failed.test')).nodes.slice(1, 2));
      const waiting = [
        { workflow: below, after: 'ask' },
        { workflow: top, after: 'call' },
      ];
      expect(where(waiting)).toEqual([]);
      top.edges.push({ id: 'f', source: 'call', target: 'f', label: 'failure' });
      expect(where(waiting)).toEqual(['failed.test']);
    });

    it('knows that a run can fail after the yes, before it asks again', () => {
      const below = chain('b', ['ask', 'approval'], tell('a', 'a.test'), [
        'again',
        'approval',
      ]);
      const top = chain('t', ['call', 'workflow', { workflowId: 'b' }]);
      const failed = chain('x', tell('f', 'failed.test')).nodes.slice(1, 2);
      top.nodes.push(...failed);
      const waiting = [
        { workflow: below, after: 'ask' },
        { workflow: top, after: 'call' },
      ];
      expect(where(waiting)).toEqual(['a.test']);
      top.edges.push({ id: 'f', source: 'call', target: 'f', label: 'on error' });
      expect(where(waiting)).toEqual(['a.test', 'failed.test']);
      // Without a way of its own it fails too, and so does the one above.
      const middle = chain('m', ['down', 'workflow', { workflowId: 'b' }]);
      expect(
        where([
          { workflow: below, after: 'ask' },
          { workflow: middle, after: 'down' },
          { workflow: top, after: 'call' },
        ]),
      ).toEqual(['a.test', 'failed.test']);
    });

    it('knows what the workflow above gave to the one that asks', () => {
      const get: Step = ['get', 'http', { http: { url: '{{input.site}}' } }];
      const below = {
        ...chain('b', ['ask', 'approval'], get),
        inputs: [{ name: 'site' }],
      };
      const top = chain('t', ['call', 'workflow', { workflowId: 'b' }]);
      const said = (waiting: Waiting[]): string =>
        touchSentence(touchesAfter(waiting, names()));
      // Started alone, a person writes the input.
      const alone = said([{ workflow: below, after: 'ask' }]);
      const inside = said([
        { workflow: below, after: 'ask' },
        { workflow: top, after: 'call' },
      ]);
      expect(alone).toMatch(/^reads from the web/);
      expect(inside).toMatch(/^opens, with texts of this run in it,/);
    });

    it('counts other ways that only wait for the answer', () => {
      const workflow = chain('w', ['ask', 'approval'], tell('b', 'b.test'));
      workflow.nodes.push(...chain('x', tell('side', 'side.test')).nodes.slice(1, 2));
      workflow.edges.push(
        { id: 's', source: 'start', target: 'side' },
        { id: 't', source: 'side', target: 'end' },
      );
      const done = new Set(['start', 'ask']);
      expect(where([{ workflow, after: 'ask', done }])).toEqual(['b.test', 'side.test']);
      done.add('side');
      expect(where([{ workflow, after: 'ask', done }])).toEqual(['b.test']);
    });
  });

  it('says when a file is replaced, and where it is', () => {
    const save = (path: string, replace?: boolean): Step => [
      path,
      'file',
      { file: { action: 'save', path, text: 'x', ...(replace && { replace }) } },
    ];
    const workflow = {
      ...chain('w', save('week.md'), save('~/Sites/index.html', true)),
      defaults: { repoDir: '/home/me/letters' },
    };
    expect(touchSentence(touchLabel(workflow, names()))).toBe(
      'saves a new file week.md in letters; replaces the file ~/Sites/index.html.',
    );
    const dated = chain('w', save('Report {{run.date}}.md'));
    expect(touchSentence(touchLabel(dated, names()))).toBe(
      'saves a new file Report (date of the run).md in the folder of the run.',
    );
  });

  it('says what happens with e-invoices', () => {
    const { touches } = touchLabel(
      chain(
        'w',
        [
          'check',
          'file',
          {
            file: { action: 'invoice', path: '~/In', invoice: { earlier: '~/All.csv' } },
          },
        ],
        [
          'make',
          'file',
          { file: { action: 'makeInvoice', path: '~/New.xml', text: 'x' } },
        ],
        [
          'send',
          'http',
          {
            http: {
              url: 'https://peppol.test/send',
              method: 'post',
              body: { type: 'json', text: '{"a":"{{invoice.xml}}"}' },
              invoice: '~/New.xml',
            },
          },
        ],
      ),
      names(),
    );
    const all = JSON.stringify(touches);
    for (const words of [
      'Reads e-invoices from',
      '~/All.csv',
      'Saves a new e-invoice as',
      'Sends data to',
      'peppol.test',
    ])
      expect(all).toContain(words);
  });

  it('knows every word for a failure, and a run that ends without a last step', () => {
    const post = {
      http: { method: 'post' as const, url: 'https://last.test' },
    };
    const calls = chain(
      'top',
      ['call', 'workflow', { workflowId: 'below' }],
      ['last', 'http', post],
    );
    const below = chain(
      'below',
      ['get', 'http', { http: { url: 'https://a.test' } }],
      ['ask', 'approval'],
    );
    const asks = (): boolean | undefined =>
      touchLabel(
        calls,
        names({ lookup: (id) => (id === 'below' ? below : undefined) }),
      ).touches.find((touch) => touch.where.includes('last.test'))?.asks;
    const label = (workflow: Workflow, source: string, text?: string): void => {
      workflow.edges = workflow.edges.map(({ id, source: from, target }) => ({
        id,
        source: from,
        target,
        ...(from === source && text !== undefined && { label: text }),
      }));
    };
    expect(asks()).toBe(true);
    // The run below can fail before it asks.
    label(calls, 'call', 'On failure');
    expect(asks()).toBe(false);
    label(calls, 'call');
    expect(asks()).toBe(true);
    // When it only asks after a failure, it ends well without a question.
    label(below, 'get', 'error');
    expect(asks()).toBe(false);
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
