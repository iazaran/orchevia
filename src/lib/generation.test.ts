import { describe, expect, it } from 'vitest';
import {
  changedReviewedWorkflows,
  applyAssistancePreview,
  assistanceChanges,
  defaultDrafter,
  draftSources,
  matchingApps,
  reviewAssignments,
  suggestedPicks,
  type GenerationPreview,
  drafterOptions,
  drafterValue,
  liveDrafter,
  parseDrafter,
  resolveAssistanceProfile,
  describeGeneratedStep,
  parseInputDeclarations,
  resolveGeneratorProfile,
  summarizeGenerationExplanation,
} from './generation';
import { BUILTIN_ADAPTERS, createDefaultProfile } from './agents';
import type { McpServerConfig } from './integrations';
import {
  CURRENT_SCHEMA_VERSION,
  createEmptyWorkflow,
  type StoredWorkflow,
  type Workflow,
  type WorkflowNode,
} from './workflow';

describe('resolveGeneratorProfile', () => {
  it('prefers the workflowGenerator role on the requested adapter', () => {
    const profiles = [
      { id: 'a', adapter: 'claude', role: 'implementation' },
      { id: 'b', adapter: 'claude', role: 'workflowGenerator' },
      { id: 'c', adapter: 'codex', role: 'workflowGenerator' },
    ];
    expect(resolveGeneratorProfile(profiles, 'claude')).toBe('b');
    expect(resolveGeneratorProfile(profiles, 'codex')).toBe('c');
  });

  it('falls back to any profile on the adapter, else null', () => {
    const profiles = [{ id: 'a', adapter: 'claude', role: 'implementation' }];
    expect(resolveGeneratorProfile(profiles, 'claude')).toBe('a');
    expect(resolveGeneratorProfile(profiles, 'codex')).toBeNull();
    expect(resolveGeneratorProfile([], 'claude')).toBeNull();
  });
});

describe('parseInputDeclarations', () => {
  it('parses NAME and NAME=default lines, skips blanks and comments', () => {
    const { inputs, problems } = parseInputDeclarations(
      'KEY\nbranch=feature/x\n# comment\n\nbad name\nKEY=dup',
    );
    expect(inputs).toEqual([
      { name: 'KEY', default: undefined, required: true },
      { name: 'branch', default: 'feature/x', required: false },
    ]);
    expect(problems).toHaveLength(2);
  });
});

describe('describeGeneratedStep', () => {
  it('shows the actual native operation and its target', () => {
    expect(
      describeGeneratedStep({
        id: 'branch',
        type: 'git',
        position: { x: 0, y: 0 },
        config: { gitOp: { op: 'branchCreate', name: 'feature/x' } },
      }),
    ).toBe('Make the branch feature/x');
    expect(
      describeGeneratedStep({
        id: 'pr',
        type: 'github',
        position: { x: 0, y: 0 },
        config: {
          githubOp: {
            op: 'createPr',
            title: 'Feature x',
            base: 'main',
            head: 'feature/x',
            draft: true,
          },
        },
      }),
    ).toBe('Open a draft pull request: Feature x (feature/x → main)');
    expect(
      describeGeneratedStep({
        id: 'stage',
        type: 'git',
        position: { x: 0, y: 0 },
        config: { gitOp: { op: 'stage', paths: ['src/a.ts', 'src/b.ts'] } },
      }),
    ).toBe('For the commit: src/a.ts, src/b.ts');
    expect(
      describeGeneratedStep({
        id: 'stage-empty',
        type: 'git',
        position: { x: 0, y: 0 },
        config: { gitOp: { op: 'stage' } },
      }),
    ).toBe('For the commit: no files chosen yet');
    expect(
      describeGeneratedStep({
        id: 'missing',
        type: 'git',
        position: { x: 0, y: 0 },
        config: {},
      }),
    ).toBe('Nothing chosen yet');
  });

  it('identifies ticket, MCP, Agent, and CLI steps', () => {
    expect(
      describeGeneratedStep({
        id: 'ticket',
        type: 'ticket',
        position: { x: 0, y: 0 },
        config: { ticketKey: '{{input.ticket}}' },
      }),
    ).toBe('Ticket: {{input.ticket}}');
    expect(
      describeGeneratedStep({
        id: 'tool',
        type: 'mcp',
        position: { x: 0, y: 0 },
        config: { mcpTool: 'searchJiraIssuesUsingJql' },
      }),
    ).toBe('MCP tool: searchJiraIssuesUsingJql');
    expect(
      describeGeneratedStep({
        id: 'query',
        type: 'mcp',
        position: { x: 0, y: 0 },
        config: {
          mcpTool: 'searchJiraIssuesUsingJql',
          mcpArgs: { jql: 'project = VAC' },
        },
      }),
    ).toBe('MCP tool: searchJiraIssuesUsingJql · jql: project = VAC');
    expect(
      describeGeneratedStep({
        id: 'agent',
        type: 'agent',
        position: { x: 0, y: 0 },
        config: { agentRole: 'implementation', prompt: 'Implement' },
      }),
    ).toBe('The AI for Maker');
    expect(
      describeGeneratedStep({
        id: 'cmd',
        type: 'command',
        position: { x: 0, y: 0 },
        config: { executable: 'cargo', args: ['test'] },
      }),
    ).toBe('CLI: cargo test');
    expect(
      describeGeneratedStep({
        id: 'script',
        type: 'command',
        position: { x: 0, y: 0 },
        config: { scriptFile: 'scripts/ci.sh', args: ['--all checks'] },
      }),
    ).toBe('Script: bash scripts/ci.sh "--all checks"');
    expect(
      describeGeneratedStep({
        id: 'blank',
        type: 'command',
        position: { x: 0, y: 0 },
        config: {},
      }),
    ).toBe('CLI: missing');
  });
});

describe('summarizeGenerationExplanation', () => {
  it('shows a short useful preview while preserving the full explanation separately', () => {
    const long =
      'Use the configured Jira MCP tool. ' + 'Detailed setup and caveats. '.repeat(25);
    expect(summarizeGenerationExplanation(long)).toBe(
      'Use the configured Jira MCP tool.…',
    );
    expect(summarizeGenerationExplanation('Simple plan.')).toBe('Simple plan.');
  });
});

it('describes each resolved exact reviewer and project command in preview', () => {
  const profiles = [
    {
      id: 'claude',
      name: 'Claude deep review',
      adapter: 'claude' as const,
      model: 'fable',
    },
    {
      id: 'codex',
      name: 'Codex deep review',
      adapter: 'codex' as const,
      model: 'gpt-6.1-sol',
    },
  ];
  for (const profile of profiles) {
    const description = describeGeneratedStep(
      {
        id: profile.id,
        type: 'agent',
        position: { x: 0, y: 0 },
        config: { agentProfileId: profile.id, prompt: 'Review' },
      },
      profiles,
    );
    expect(description).toContain(profile.name);
    expect(description).toContain(profile.model);
  }
  expect(
    describeGeneratedStep({
      id: 'tests',
      type: 'command',
      position: { x: 0, y: 0 },
      config: { executable: 'sh', args: ['-c', '{{input.testCommand}}'] },
    }),
  ).toContain('{{input.testCommand}}');
});

it('assistance profile prefers its dedicated role, then the existing generator', () => {
  expect(
    resolveAssistanceProfile(
      [
        { id: 'generator', adapter: 'claude', role: 'workflowGenerator' },
        { id: 'assistant', adapter: 'claude', role: 'workflowAssistance' },
      ],
      'claude',
    ),
  ).toBe('assistant');
});

it('applying assistance retains identity and refuses a stale edited base', () => {
  const base = {
    schemaVersion: 6,
    id: 'existing',
    name: 'Current',
    nodes: [],
    edges: [],
    inputs: [],
  };
  const proposed = { ...base, id: 'draft', name: 'Improved' };
  expect(applyAssistancePreview(base, base, proposed)).toEqual({
    ...proposed,
    id: base.id,
  });
  expect(() =>
    applyAssistancePreview(base, { ...base, name: 'Edited meanwhile' }, proposed),
  ).toThrow('changed');
});

it('accepts a proposal when only the order of the saved settings differs', () => {
  const workflow = createEmptyWorkflow('Tickets');
  const withArgs = (mcpArgs: Record<string, string>): Workflow => {
    return {
      ...workflow,
      id: 'wf-tickets',
      nodes: [
        ...workflow.nodes,
        {
          id: 'search',
          type: 'mcp',
          position: { x: 0, y: 0 },
          config: { mcpTool: 'search', mcpArgs },
        },
      ],
    };
  };
  const base = withArgs({ query: 'open', limit: '5' });
  expect(
    applyAssistancePreview(base, withArgs({ limit: '5', query: 'open' }), base).id,
  ).toBe('wf-tickets');
  expect(() =>
    applyAssistancePreview(base, withArgs({ limit: '6', query: 'open' }), base),
  ).toThrow('changed');
});

describe('who drafts a workflow', () => {
  const profiles = [
    { id: 'gen', adapter: 'codex' as const, role: 'workflowGenerator' },
    { id: 'assist', adapter: 'claude' as const, role: 'workflowAssistance' },
    { id: 'writer', adapter: 'claude' as const, role: 'writer' },
  ];
  it('round-trips a choice and rejects anything else', () => {
    for (const choice of [
      { kind: 'profile', id: 'p-1' },
      { kind: 'new', adapter: 'gemini' },
    ] as const)
      expect(parseDrafter(drafterValue(choice))).toEqual(choice);
    for (const bad of [null, '', 'profile:', 'new:custom', 'new:nope', 'claude'])
      expect(parseDrafter(bad)).toBeNull();
  });
  it('drops a picked drafter whose profile is gone or whose CLI has one now', () => {
    expect(liveDrafter('profile:writer', profiles)).toEqual({
      kind: 'profile',
      id: 'writer',
    });
    expect(liveDrafter('profile:gone', profiles)).toBeNull();
    expect(liveDrafter('new:gemini', profiles)).toEqual({
      kind: 'new',
      adapter: 'gemini',
    });
    expect(liveDrafter('new:claude', profiles)).toBeNull();
    expect(liveDrafter(null, profiles)).toBeNull();
  });
  it('offers every profile, then each built-in CLI without one', () => {
    const options = drafterOptions(profiles);
    expect(options.slice(0, 3)).toEqual(
      profiles.map((p) => ({ kind: 'profile', id: p.id })),
    );
    expect(options.slice(3).map((o) => (o.kind === 'new' ? o.adapter : o.id))).toEqual(
      BUILTIN_ADAPTERS.filter((a) => a !== 'claude' && a !== 'codex'),
    );
  });
  it('starts on the saved assistance profile, then the last pick, then the role', () => {
    expect(defaultDrafter(profiles, [], 'assist', { assistance: 'writer' })).toEqual({
      kind: 'profile',
      id: 'writer',
    });
    expect(defaultDrafter(profiles, [], 'assist')).toEqual({
      kind: 'profile',
      id: 'assist',
    });
    expect(defaultDrafter(profiles, [], 'generate')).toEqual({
      kind: 'profile',
      id: 'gen',
    });
    expect(defaultDrafter(profiles, [], 'generate', { last: 'profile:writer' })).toEqual({
      kind: 'profile',
      id: 'writer',
    });
    // A stale pick (deleted profile, CLI that has a profile now) is skipped.
    expect(defaultDrafter(profiles, [], 'generate', { last: 'profile:gone' })).toEqual({
      kind: 'profile',
      id: 'gen',
    });
    expect(defaultDrafter(profiles, [], 'generate', { last: 'new:claude' })).toEqual({
      kind: 'profile',
      id: 'gen',
    });
  });
  it('sets up a profile on the first installed CLI when none fits', () => {
    expect(defaultDrafter([], ['opencode'], 'generate')).toEqual({
      kind: 'new',
      adapter: 'opencode',
    });
    expect(
      defaultDrafter(
        [{ id: 'w', adapter: 'opencode', role: 'writer' }],
        ['opencode'],
        'generate',
      ),
    ).toEqual({ kind: 'profile', id: 'w' });
    expect(defaultDrafter([], [], 'generate')).toEqual({
      kind: 'new',
      adapter: 'claude',
    });
  });
});

describe('assistanceChanges', () => {
  it('ignores reordered settings and avoids reporting a rename to the same label', () => {
    const step: WorkflowNode = {
      id: 'work',
      type: 'agent',
      position: { x: 0, y: 0 },
      config: { prompt: 'Write', agentProfileId: 'writer', workingDir: '/project' },
    };
    const base: Workflow = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      id: 'example',
      name: 'Example',
      nodes: [step],
      edges: [],
      defaults: { repoDir: '/project', branch: 'main' },
    };
    const proposed: Workflow = {
      ...base,
      defaults: { branch: 'main', repoDir: '/project' },
      nodes: [
        {
          ...step,
          label: 'AI step',
          config: { workingDir: '/project', agentProfileId: 'writer', prompt: 'Write' },
        },
      ],
    };
    expect(assistanceChanges(base, proposed)).toEqual({
      summary: [],
      details: [{ field: 'work.label', before: null, after: 'AI step' }],
    });
    const config = { workingDir: '/project', prompt: 'Review', agentProfileId: 'writer' };
    Reflect.set(config, 'timeoutSecs', undefined);
    expect(
      assistanceChanges(base, { ...base, nodes: [{ ...step, config }] }).summary,
    ).toEqual([{ field: 'work.config', text: 'Change the prompt for “AI step”' }]);
  });

  it('names new rules for the AI steps apart from the other settings', () => {
    const base = createEmptyWorkflow('Rules');
    const rules = { ...base, defaults: { ...base.defaults, aiRules: 'Be short.' } };
    expect(assistanceChanges(base, rules).summary).toEqual([
      { field: 'aiRules', text: 'Change the rules for every AI step' },
    ]);
    const copy = { ...rules, defaults: { ...rules.defaults, worktree: true } };
    expect(assistanceChanges(rules, copy).summary).toEqual([
      { field: 'defaults', text: 'Change workflow defaults' },
    ]);
  });

  it('names changed usage limits', () => {
    const base = createEmptyWorkflow('Limits');
    const limited: Workflow = { ...base, limits: { maxAgentAttempts: 3 } };
    expect(assistanceChanges(base, limited).summary).toEqual([
      { field: 'limits', text: 'Change usage limits' },
    ]);
    expect(assistanceChanges(limited, limited).details).toEqual([]);
  });

  it.each([
    {
      type: 'agent',
      before: { prompt: 'Draft the note', agentProfileId: 'writer' },
      after: { prompt: 'Check the note', agentProfileId: 'reviewer' },
      expected: 'Change the prompt and other settings for “Work”',
    },
    {
      type: 'command',
      before: { executable: 'pnpm', args: ['test'], workingDir: 'old' },
      after: { executable: 'pnpm', args: ['lint'], workingDir: 'new' },
      expected: 'Change the command and other settings for “Work”',
    },
  ] satisfies {
    type: WorkflowNode['type'];
    before: WorkflowNode['config'];
    after: WorkflowNode['config'];
    expected: string;
  }[])('calls out mixed edits to a $type step', ({ type, before, after, expected }) => {
    const step: WorkflowNode = {
      id: 'work',
      type,
      label: 'Work',
      position: { x: 0, y: 0 },
      config: before,
    };
    const base: Workflow = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      id: 'example',
      name: 'Example',
      nodes: [step],
      edges: [],
    };
    const proposed = { ...base, nodes: [{ ...step, config: after }] };
    expect(assistanceChanges(base, proposed)).toEqual({
      summary: [{ field: 'work.config', text: expected }],
      details: [{ field: 'work.config', before, after }],
    });
  });

  it('names prompts, commands and added step types while grouping layout moves', () => {
    const draft: WorkflowNode = {
      id: 'draft',
      type: 'agent',
      label: 'Draft',
      position: { x: 0, y: 0 },
      config: { prompt: 'Draft the note' },
    };
    const check: WorkflowNode = {
      id: 'check',
      type: 'command',
      label: 'Check',
      position: { x: 0, y: 100 },
      config: { executable: 'pnpm', args: ['test'] },
    };
    const base: Workflow = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      id: 'example',
      name: 'Example',
      nodes: [draft, check],
      edges: [{ id: 'draft-check', source: 'draft', target: 'check' }],
    };
    const proposed: Workflow = {
      ...base,
      nodes: [
        {
          ...draft,
          label: 'Write note',
          position: { x: 0, y: 40 },
          config: { prompt: 'Draft a short note' },
        },
        {
          ...check,
          position: { x: 0, y: 160 },
          config: { executable: 'pnpm', args: ['lint'] },
        },
        {
          id: 'approve',
          type: 'approval',
          label: 'Review',
          position: { x: 0, y: 260 },
          config: {},
        },
        {
          id: 'publish',
          type: 'command',
          position: { x: 0, y: 360 },
          config: { executable: 'echo' },
        },
      ],
      edges: [...base.edges, { id: 'check-approve', source: 'check', target: 'approve' }],
    };
    const result = assistanceChanges(base, proposed);
    expect(result.summary.map(({ text }) => text)).toEqual([
      'Rename “Draft” to “Write note”',
      'Change the prompt for “Write note”',
      'Change the command for “Check”',
      'Add “Review” (Approval)',
      'Add Command',
      'Change step connections',
      'Move 2 steps on the map',
    ]);
    expect(result.details).toContainEqual({
      field: 'check.config',
      before: { executable: 'pnpm', args: ['test'] },
      after: { executable: 'pnpm', args: ['lint'] },
    });
    expect(result.details.map(({ field }) => field)).toEqual(
      expect.arrayContaining([
        'draft.config',
        'draft.position',
        'check.position',
        'edges',
      ]),
    );
    expect(assistanceChanges(base, structuredClone(base))).toEqual({
      summary: [],
      details: [],
    });
  });
});

it('honors explicit defaults and prefers a detected custom CLI to an unavailable automatic role', () => {
  const choices = [
    { id: 'off', role: 'workflowGenerator', adapter: 'claude' as const },
    { id: 'on', adapter: 'custom' as const },
  ];
  expect(defaultDrafter(choices, [], 'generate', {}, (p) => p.id === 'on')).toEqual({
    kind: 'profile',
    id: 'on',
  });
  expect(
    defaultDrafter(
      choices,
      [],
      'generate',
      { generator: 'off', last: 'profile:on' },
      (p) => p.id === 'on',
    ),
  ).toEqual({ kind: 'profile', id: 'off' });
});
it('never guesses an app and keeps the original bindings of assisted steps', () => {
  const wf = createEmptyWorkflow('Test');
  const node: WorkflowNode = {
    type: 'mcp',
    id: 'm',
    position: { x: 0, y: 0 },
    config: { mcpTool: 'find' },
  };
  const agent: WorkflowNode = {
    type: 'agent',
    id: 'a',
    position: node.position,
    config: { agentProfileId: 'kept' },
  };
  wf.nodes.push(node, agent);
  const preview: GenerationPreview = {
    workflow: wf,
    generationId: 'g',
    proposalName: 'Test',
    explanation: '',
    issues: [],
    unavailable: [],
    riskLabels: [],
    riskyNodes: [],
    blocking: [],
    repairs: [],
    setupNeeded: [],
    unmappedRoles: [],
    mcpTools: { one: ['find'], two: ['find'], off: ['find'] },
  };
  const apps = ['one', 'two', 'off'].map((id) => ({
    id,
    name: id,
    enabled: id !== 'off',
    command: 'app',
    args: [],
  }));
  const alternate = createDefaultProfile('codex');
  preview.mcpSources = apps;
  expect(matchingApps(node, preview, apps).map((s) => s.id)).toEqual(['one', 'two']);
  expect(matchingApps(node, { ...preview, mcpTools: {} }, apps.slice(0, 1))).toEqual([]);
  const assist = reviewAssignments(
    preview,
    new Map([
      ['m', 'one'],
      ['a', alternate.id],
    ]),
    alternate,
    [alternate],
    apps,
    wf,
  );
  expect(assist.workflow).toEqual(wf);
  const warning = "No AI does the work 'writer' yet.";
  const locked = structuredClone(wf);
  locked.nodes.push({ ...agent, id: 'lost', config: { agentRole: 'writer' } });
  const unfinished = reviewAssignments(
    {
      ...preview,
      workflow: locked,
      unmappedRoles: ['writer'],
      unavailable: [warning],
      blocking: [warning],
    },
    new Map(),
    alternate,
    [alternate],
    apps,
    locked,
  );
  expect(unfinished.unavailable).toContain(warning);
  expect(unfinished.workflow).toEqual(locked);
  const draft = reviewAssignments(
    preview,
    new Map(),
    alternate,
    [alternate],
    apps.slice(0, 1),
    null,
  );
  expect(
    draft.workflow.nodes.find((n) => n.id === 'm')?.config.mcpServerId,
  ).toBeUndefined();
  expect(draft.blocking.join()).toContain('needs an AI');
});

it('prefers a detected CLI over an unverified custom path when there is no explicit pick', () => {
  const unverified = {
    id: 'unknown',
    adapter: 'custom' as const,
    role: 'workflowGenerator',
  };
  expect(defaultDrafter([unverified], ['codex'], 'generate', {}, () => null)).toEqual({
    kind: 'new',
    adapter: 'codex',
  });
  expect(
    defaultDrafter(
      [unverified],
      ['codex'],
      'generate',
      { last: 'profile:unknown' },
      () => null,
    ),
  ).toEqual({ kind: 'profile', id: 'unknown' });
});

describe('suggestedPicks', () => {
  const app = (id: string): McpServerConfig => ({
    id,
    name: id,
    command: 'npx',
    args: [id],
    enabled: true,
  });
  const step = (
    id: string,
    type: WorkflowNode['type'],
    mcpTool?: string,
  ): WorkflowNode => ({
    id,
    type,
    label: id,
    position: { x: 0, y: 0 },
    config: mcpTool === undefined ? {} : { mcpTool },
  });
  const stored = (name: string, id = name, runs?: string): StoredWorkflow => {
    const definition = createEmptyWorkflow(name);
    definition.id = id;
    if (runs !== undefined)
      definition.nodes.push({
        ...step('inner', 'workflow'),
        config: { workflowId: runs },
      });
    return {
      id,
      name,
      definition,
      createdAt: '',
      updatedAt: '',
    };
  };
  const draftOf = (
    nodes: WorkflowNode[],
    more: Partial<GenerationPreview>,
  ): GenerationPreview => ({
    generationId: 'gen',
    proposalName: 'Draft',
    workflow: { ...createEmptyWorkflow('Draft'), id: 'draft', nodes },
    explanation: '',
    riskLabels: [],
    repairs: [],
    blocking: [],
    unmappedRoles: [],
    unavailable: [],
    issues: [],
    setupNeeded: [],
    riskyNodes: [],
    ...more,
  });

  it('takes an app only when it is the only one that offers the tool', () => {
    const servers = [app('mail'), app('mail-work'), app('notes')];
    const preview = draftOf(
      [step('send', 'mcp', 'send_mail'), step('find', 'mcp', 'find_note')],
      {
        mcpTools: {
          mail: ['send_mail'],
          'mail-work': ['send_mail'],
          notes: ['find_note'],
        },
        mcpSources: servers,
      },
    );
    expect([...suggestedPicks(preview, servers, [], null)]).toEqual([['find', 'notes']]);
    // Changed since it was checked, or a step that was there before.
    const changed = servers.map((s) => ({ ...s, args: ['other'] }));
    expect(suggestedPicks(preview, changed, [], null).size).toBe(0);
    expect(suggestedPicks(preview, servers, [], preview.workflow).size).toBe(0);
  });

  it('leaves the app open when another account of it did not answer', () => {
    const work = { ...app('work'), name: 'Work', args: ['-y', 'notes-mcp@latest'] };
    const home = { ...app('home'), name: 'Home', args: ['-y', 'notes-mcp@latest'] };
    const other = { ...app('other'), name: 'Clock', args: ['-y', 'clock-mcp@latest'] };
    const preview = draftOf([step('find', 'mcp', 'find_note')], {
      mcpTools: { work: ['find_note'] },
      mcpSources: [work],
    });
    expect(suggestedPicks(preview, [work, home], [], null).size).toBe(0);
    // Another service, or an account that is switched off.
    expect(
      suggestedPicks(preview, [work, other, { ...home, enabled: false }], [], null).get(
        'find',
      ),
    ).toBe('work');
  });

  it('notices a saved workflow that changed after the review', () => {
    const run = (id: string, workflowId: string): WorkflowNode => ({
      ...step(id, 'workflow'),
      config: { workflowId },
    });
    const draft = { ...createEmptyWorkflow('Draft'), nodes: [run('one', 'a')] };
    const a = stored('A', 'a');
    const edited = {
      ...a,
      definition: { ...a.definition, inputs: [{ name: 'to', required: true }] },
    };
    expect(changedReviewedWorkflows(draft, [a], [structuredClone(a)])).toEqual([]);
    expect(changedReviewedWorkflows(draft, [a], [edited])).toEqual([
      { id: 'one', step: 'one', gone: false },
    ]);
    expect(changedReviewedWorkflows(draft, [a], [])).toEqual([
      { id: 'one', step: 'one', gone: true },
    ]);
    // The same for a workflow that the chosen one runs.
    const outer = stored('Outer', 'outer', 'a');
    const runsOuter = { ...draft, nodes: [run('one', 'outer')] };
    expect(changedReviewedWorkflows(runsOuter, [outer, a], [outer, a])).toEqual([]);
    expect(changedReviewedWorkflows(runsOuter, [outer, a], [outer, edited])).toHaveLength(
      1,
    );
    // A step that was there before is not part of this review.
    expect(changedReviewedWorkflows(draft, [a], [edited], draft)).toEqual([]);
  });

  it('takes a saved workflow by a name that only one has', () => {
    const steps = ['one', 'two', 'three', 'four'].map((id) => step(id, 'workflow'));
    const preview = draftOf(steps, {
      stepWorkflows: { one: 'weekly REPORT', two: 'Twin', three: 'Unknown' },
    });
    const all = [
      stored('Weekly  report ', 'w'),
      stored('Twin', 'a'),
      stored('twin', 'b'),
    ];
    const picks = suggestedPicks(preview, [], all, null);
    expect([...picks]).toEqual([['one', 'w']]);

    const reviewed = reviewAssignments(preview, picks, undefined, [], [], null, all);
    expect(reviewed.workflow.nodes[0]?.config.workflowId).toBe('w');
    expect(reviewed.blocking).toEqual([]);
    // Deleted in the meantime.
    expect(
      reviewAssignments(preview, picks, undefined, [], [], null, []).blocking,
    ).toEqual(['Choose a saved workflow for one or leave it for later.']);
  });

  it('never suggests a workflow that would run itself', () => {
    const base = { ...createEmptyWorkflow('Base'), id: 'base' };
    const preview = draftOf([...base.nodes, step('new', 'workflow')], {
      stepWorkflows: { new: 'Runs the base' },
    });
    preview.workflow.id = 'base';
    const all = [stored('Base', 'base'), stored('Runs the base', 'r', 'base')];
    expect(suggestedPicks(preview, [], all, base).size).toBe(0);
    preview.stepWorkflows = { new: 'Base' };
    expect(suggestedPicks(preview, [], all, base).size).toBe(0);
  });

  it('says what a draft can use', () => {
    expect(draftSources([app('a'), { ...app('b'), enabled: false }], [])).toBe(
      'The draft can use your 1 connected app, and the programs on this computer.',
    );
    expect(draftSources([app('a'), app('b')], [stored('One')])).toBe(
      'The draft can use your 2 connected apps and 1 saved workflow, and the programs on this computer.',
    );
    expect(draftSources([], [])).toContain('Settings → Apps');
  });
});
