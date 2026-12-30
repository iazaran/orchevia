import { expect, it, vi } from 'vitest';
import {
  builtinTemplates,
  instantiateTemplateLocal,
  templateNeedsRepository,
} from './templates';
import { __setMockBackendForTests } from './backend';
import { createDefaultProfile } from './agents';
import { missingToolGrants } from './permissions';
import {
  setWorkflowDefaults,
  validateWorkflowLocal,
  type NodeConfig,
  type StoredNodeResult,
} from './workflow';

it('creates independent workflow clones on repeated template use', () => {
  const template = builtinTemplates()[0];
  if (!template) throw new Error('fixture');
  const roles = {
    planning: 'plan',
    implementation: 'impl',
    fastReview: 'fast',
    deepReview: 'deep',
  };
  const first = instantiateTemplateLocal(template, roles).workflow;
  const second = instantiateTemplateLocal(template, roles).workflow;
  expect(first.id).not.toBe(second.id);
  expect(first.nodes.map((n) => n.id)).not.toEqual(second.nodes.map((n) => n.id));
});

it('mirrors all portable templates, required commands and role setup', () => {
  const templates = builtinTemplates();
  expect(templates).toHaveLength(70);
  for (const template of templates) {
    const roles = Object.fromEntries(
      template.workflow.nodes.flatMap((n) =>
        n.config.agentRole ? [[n.config.agentRole, 'profile-' + n.config.agentRole]] : [],
      ),
    );
    const preview = instantiateTemplateLocal(template, roles);
    expect(preview.workflow.nodes).toHaveLength(template.workflow.nodes.length);
    expect(preview.workflow.nodes.filter((n) => n.type === 'approval')).toHaveLength(
      template.workflow.nodes.filter((n) => n.type === 'approval').length,
    );
    for (const node of template.workflow.nodes.filter(
      (n) => n.type === 'command' && /test/i.test(n.label ?? ''),
    )) {
      expect(node.config.executable).toBe('sh');
      expect(node.config.args).toEqual(['-c', '{{input.testCommand}}']);
      expect(template.workflow.inputs).toContainEqual(
        expect.objectContaining({ name: 'testCommand', required: true }),
      );
    }
    if (Object.keys(roles).length)
      expect(() => instantiateTemplateLocal(template, {})).toThrow(/role mapping/i);
  }
  const repoTemplate = templates.find((t) => t.id === 'ticket-to-pr');
  if (!repoTemplate) throw new Error('fixture');
  expect(
    instantiateTemplateLocal(repoTemplate, {
      implementation: 'impl',
      fastReview: 'fast',
      deepReview: 'deep',
    }).setupNeeded.length,
  ).toBeGreaterThan(0);
});

it('ships templates whose AI steps ask before they start', () => {
  const asking = builtinTemplates()
    .filter((t) => t.workflow.nodes.some((n) => n.config.askQuestions === true))
    .map((t) => t.id);
  expect(asking).toEqual([
    'product-spec',
    'skill-asks-first',
    'write-after-questions',
    'feature-interview',
  ]);
  const skill = builtinTemplates().find((t) => t.id === 'skill-asks-first');
  if (!skill) throw new Error('fixture');
  // The asking step gets three rounds (the default); the work step one.
  expect(
    skill.workflow.nodes
      .filter((n) => n.config.askQuestions === true)
      .map((n) => n.config.maxQuestionRounds),
  ).toEqual([undefined, 1]);
  expect(skill.workflow.inputs?.map((i) => i.name)).toEqual(['request', 'skill']);
});

it('starts the first workflow without a repository or agent profile', () => {
  const starter = builtinTemplates().find((t) => t.id === 'first-workflow');
  if (!starter) throw new Error('Missing First Workflow template');
  const preview = instantiateTemplateLocal(starter, {});
  expect(preview.setupNeeded).toEqual([]);
  expect(preview.workflow.nodes.map((n) => n.type)).toEqual([
    'start',
    'command',
    'approval',
    'command',
    'end',
  ]);
});

it('asks for a project only for the sample that reads Git', () => {
  const samples = builtinTemplates().filter((t) => t.category === 'getting-started');
  expect(samples.filter(templateNeedsRepository).map((t) => t.id)).toEqual([
    'change-report',
  ]);
});

it('persists user templates and uses simple portable documents', async () => {
  localStorage.clear();
  let backend = __setMockBackendForTests();
  const profiles = ['planning', 'implementation', 'fastReview', 'deepReview'].map(
    (role) => ({ ...createDefaultProfile('claude'), role, name: role }),
  );
  for (const p of profiles) await backend.saveAgentProfile(p);
  const t = (await backend.listTemplates()).builtin[0];
  if (!t) throw new Error('fixture');
  const preview = await backend.instantiateTemplate(t.id, true);
  await backend.saveWorkflow(preview.workflow);
  const saved = await backend.saveWorkflowAsTemplate(
    preview.workflow.id,
    'My pattern',
    'feature',
  );
  const json = await backend.exportTemplate(saved.id, false);
  expect(json).not.toContain('position');
  backend = __setMockBackendForTests();
  expect((await backend.listTemplates()).user).toHaveLength(1);
  const imported = await backend.importTemplate(json);
  expect(imported.name).toBe('My pattern');
  expect(await backend.deleteUserTemplate(saved.id)).toBe(true);
  await expect(
    backend.importTemplate(
      json.replace('Read the repository', 'password: hunter22 Read the repository'),
    ),
  ).rejects.toThrow('looks like a password or a key');
  // A text about passwords is no password.
  await expect(
    backend.importTemplate(
      json.replace('Read the repository', 'Never print a password. Read the repository'),
    ),
  ).resolves.toBeTruthy();
});

it('imports plain Simple JSON directly into a template with portable roles and configuration', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const plain = JSON.stringify({
    version: 1,
    name: 'Imported review',
    defaults: { repoDir: '/project' },
    inputs: [{ name: 'prNumber', required: true }],
    nodes: [
      { key: 'start', type: 'start', config: {} },
      {
        key: 'review',
        type: 'agent',
        role: 'deepReview',
        config: { prompt: 'Review {{input.prNumber}}', timeoutSecs: 300 },
      },
      { key: 'end', type: 'end', config: {} },
    ],
    edges: [
      { from: 'start', to: 'review' },
      { from: 'review', to: 'end' },
    ],
  });
  const before = await backend.listWorkflows();
  const imported = await backend.importTemplate(plain);
  expect(imported.name).toBe('Imported review');
  expect(imported.category).toBe('general');
  expect(imported.workflow.defaults?.repoDir).toBe('/project');
  expect(imported.workflow.nodes[1]?.config).toMatchObject({
    agentRole: 'deepReview',
    timeoutSecs: 300,
  });
  expect(await backend.listWorkflows()).toEqual(before);
  expect(await backend.exportTemplate(imported.id, false)).toContain(
    '"role": "deepReview"',
  );
});

it('imports runtime workflow JSON and refuses invalid structure without persisting a template', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const workflow = (await backend.listWorkflows())[0]?.definition;
  if (!workflow) throw new Error('fixture');
  expect((await backend.importTemplate(JSON.stringify(workflow))).name).toBe(
    workflow.name,
  );
  const count = (await backend.listTemplates()).user.length;
  for (const value of [
    null,
    [],
    {},
    { version: 1, name: 'Broken', nodes: [], edges: [] },
    {
      version: 1,
      name: 'Broken',
      nodes: [{ key: 'start', type: 'start', config: {} }],
      edges: [{ from: 'start', to: 'missing' }],
    },
  ]) {
    await expect(backend.importTemplate(JSON.stringify(value))).rejects.toThrow();
  }
  expect((await backend.listTemplates()).user).toHaveLength(count);
});

it('refuses machine-only profile bindings while allowing a portable role fallback', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const workflow = (await backend.listWorkflows())[0]?.definition;
  if (!workflow) throw new Error('fixture');
  workflow.nodes.push({
    id: 'review',
    type: 'agent',
    position: { x: 0, y: 0 },
    config: { agentProfileId: 'foreign-profile', prompt: 'Review' },
  });
  await expect(backend.importTemplate(JSON.stringify(workflow))).rejects.toThrow(
    /foreign-profile' is not there/,
  );
  const reviewer = workflow.nodes.at(-1);
  if (!reviewer) throw new Error('fixture');
  reviewer.config.agentRole = 'deepReview';
  const imported = await backend.importTemplate(JSON.stringify(workflow));
  expect(imported.workflow.nodes.at(-1)?.config.agentProfileId).toBeUndefined();
  expect(imported.workflow.nodes.at(-1)?.config.agentRole).toBe('deepReview');
  expect(await backend.exportTemplate(imported.id, false)).toContain(
    '"role": "deepReview"',
  );
});

it('ships bounded handoffs and implementation sessions in portable built-ins', () => {
  const templates = builtinTemplates();
  const ticket = templates.find((t) => t.id === 'ticket-to-pr')!;
  const config = (id: string): NodeConfig =>
    ticket.workflow.nodes.find((n) => n.id === id)!.config;
  expect(config('impl').sessionGroup).toBe('implementation-{{input.ticket}}');
  expect(config('fix').sessionGroup).toBe(config('impl').sessionGroup);
  expect(config('fix').contextRefs).toEqual(['rev_fast', 'rev_deep', 'ticket']);
  expect(config('rev_fast').sessionGroup).toBeUndefined();
  const preview = instantiateTemplateLocal(ticket, {
    implementation: 'impl-profile',
    fastReview: 'fast-profile',
    deepReview: 'deep-profile',
  });
  const fix = preview.workflow.nodes.find((n) => n.label === 'Fix findings')!;
  expect(fix.config.contextRefs).toEqual(
    ['Fast review', 'Deep review', 'Load Jira ticket'].map(
      (label) => preview.workflow.nodes.find((n) => n.label === label)?.id,
    ),
  );
  for (const template of templates) {
    for (const node of template.workflow.nodes.filter(
      (n) => n.config.contextRefs?.length,
    ))
      // Reviewers fed a whole PR or branch diff get a larger handoff, and
      // steps reading an MCP result get a whole page or search result.
      expect(node.config.contextMaxChars).toBe(
        node.config.contextRefs?.includes('diff') === true
          ? 48000
          : (node.config.contextRefs ?? []).some(
                (ref) =>
                  template.workflow.nodes.find((n) => n.id === ref)?.type === 'mcp',
              )
            ? 20000
            : 12000,
      );
  }
});

it('uses fresh invocations for built-in template steps when the local CLI cannot resume', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const profile = await backend.saveAgentProfile(createDefaultProfile('muse'));
  const roles = {
    implementation: profile.id,
    fastReview: profile.id,
    deepReview: profile.id,
  };
  const preview = await backend.instantiateTemplate('ticket-to-pr', true, roles);
  expect(preview.freshSessionSteps).toEqual(['Implement', 'Fix findings']);
  expect(
    preview.workflow.nodes.every(
      (node) =>
        node.config.sessionGroup === undefined &&
        node.config.sessionMaxTurns === undefined,
    ),
  ).toBe(true);
});

it('imports declared tools and reports which ones the mapped profiles lack', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const reviewer = {
    ...createDefaultProfile('claude'),
    id: 'prof-review',
    role: 'deepReview',
    name: 'Reviewer',
    permissionLevel: 'allowedTools' as const,
    allowedTools: ['Bash(git *)'],
  };
  await backend.saveAgentProfile(reviewer);
  const document = {
    version: 1,
    name: 'Ticket review',
    nodes: [
      { key: 'start', type: 'start', config: {} },
      {
        key: 'review',
        type: 'agent',
        role: 'deepReview',
        config: {
          prompt: 'Review',
          requiredTools: ['mcp__jira', 'Bash(git status *)'],
        },
      },
      { key: 'end', type: 'end', config: {} },
    ],
    edges: [
      { from: 'start', to: 'review' },
      { from: 'review', to: 'end' },
    ],
  };
  // Wrapper and inner document both stay version 1.
  const json = JSON.stringify({ version: 1, name: 'Ticket review', workflow: document });
  const imported = await backend.importTemplate(json);
  expect(imported.version).toBe(1);
  const agent = imported.workflow.nodes.find((n) => n.type === 'agent');
  expect(agent?.config.requiredTools).toEqual(['mcp__jira', 'Bash(git status *)']);
  const roleMap = await backend.roleMapDefault();
  const missing = missingToolGrants(imported.workflow, [reviewer], roleMap);
  expect(missing.map((m) => [m.profile.id, m.rules, m.nodes])).toEqual([
    ['prof-review', ['mcp__jira'], ['review']],
  ]);
  // Exports carry the declaration and import again unchanged.
  const exported = await backend.exportTemplate(imported.id, false);
  expect(exported).toContain('requiredTools');
  expect(
    (await backend.importTemplate(exported)).workflow.nodes.find(
      (n) => n.type === 'agent',
    )?.config.requiredTools,
  ).toEqual(['mcp__jira', 'Bash(git status *)']);
  // Invalid declarations and smuggled credentials are refused.
  const invalid = structuredClone(document);
  const node = invalid.nodes[1];
  if (node === undefined) throw new Error('fixture');
  node.config.requiredTools = ['not a rule'];
  await expect(backend.importTemplate(JSON.stringify(invalid))).rejects.toThrow(
    'Invalid allowed tool',
  );
  node.config.requiredTools = [
    "Bash(curl -H 'Authorization: Bearer 9f8e7d6c5b4a39281716' *)",
  ];
  await expect(backend.importTemplate(JSON.stringify(invalid))).rejects.toThrow(
    'looks like it carries a credential',
  );
});

it('leaves nothing on the setup list once a repository and MCP server are chosen', () => {
  // TemplatesView lists every remaining browser-validation error as setup;
  // the full validator must not invent items for a set-up built-in.
  for (const template of builtinTemplates()) {
    const roles = Object.fromEntries(
      template.workflow.nodes.flatMap((n) =>
        n.config.agentRole ? [[n.config.agentRole, 'profile-' + n.config.agentRole]] : [],
      ),
    );
    let workflow = instantiateTemplateLocal(template, roles).workflow;
    workflow = setWorkflowDefaults(workflow, '/repo', workflow.defaults?.branch ?? '');
    workflow.nodes = workflow.nodes.map((n) =>
      n.type === 'ticket' || n.type === 'mcp'
        ? { ...n, config: { mcpServerId: 'jira', ...n.config } }
        : n,
    );
    expect(
      validateWorkflowLocal(workflow).filter((i) => i.severity === 'error'),
      template.id,
    ).toEqual([]);
  }
});

it('ships MCP templates that need a server but no repository', () => {
  const ids = ['web-page-brief', 'aws-docs-answer', 'slack-digest'];
  for (const id of ids) {
    const template = builtinTemplates().find((t) => t.id === id);
    if (!template) throw new Error(id);
    const mcp = template.workflow.nodes.filter((n) => n.type === 'mcp');
    expect(mcp).toHaveLength(1);
    expect(mcp[0]?.config.mcpServerId).toBeUndefined();
    expect(
      template.workflow.nodes.some((n) => ['command', 'git', 'github'].includes(n.type)),
    ).toBe(false);
    const agent = template.workflow.nodes.find((n) => n.type === 'agent');
    expect(agent?.config.requiredTools ?? []).toEqual([]);
    expect(agent?.config.prompt).toMatch(/Do not edit any files/);
  }
});

it('runs a content template in the browser preview to the files it writes', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const profile = await backend.saveAgentProfile(createDefaultProfile('claude'));
  const blog = builtinTemplates().find((t) => t.id === 'blog-post')!;
  const roles = Object.fromEntries(
    ['planning', 'implementation', 'writer', 'deepReview'].map((role) => [
      role,
      profile.id,
    ]),
  );
  const { workflow } = instantiateTemplateLocal(blog, roles);
  await backend.saveWorkflow(workflow);
  const { runId } = await backend.runWorkflow(workflow.id, { topic: 'Weekly reports' });
  // The mock editor reports nothing, so the loop ends and the approval waits.
  await vi.waitFor(
    async () => expect((await backend.getRun(runId))?.status).toBe('paused'),
    { timeout: 4000 },
  );
  await backend.approveRun(runId, true);
  await vi.waitFor(
    async () => expect((await backend.getRun(runId))?.status).toBe('succeeded'),
    { timeout: 4000 },
  );
  const files = await backend.listRunFiles(runId);
  expect(files.files.map((f) => f.relPath).sort()).toEqual([
    'outline.md',
    'post.md',
    'social-posts.md',
  ]);
  expect(files.folders).toEqual([
    `~/Documents/Orchevia/Blog Post from a Brief (${workflow.id
      .replace(/[^A-Za-z0-9]/g, '')
      .slice(-6)
      .toLowerCase()})`,
  ]);
  const revise = workflow.nodes.find((n) => n.label === 'Revise the draft')!;
  const rows = await backend.getRunResults(runId);
  expect(rows.filter((r) => r.nodeId === revise.id).map((r) => r.status)).toEqual([
    'skipped',
  ]);
});

it('offers a local Motif report without an AI profile and a bounded opt-in summary', () => {
  const local = builtinTemplates().find((t) => t.id === 'motif');
  const briefing = builtinTemplates().find((t) => t.id === 'motif-briefing');
  if (!local || !briefing) throw new Error('Expected both Motif templates');
  const { workflow } = instantiateTemplateLocal(local, {});
  expect(workflow.nodes.map((n) => n.type)).toEqual(['start', 'git', 'end']);
  expect(workflow.inputs?.find((i) => i.name === 'motifGitHub')?.default).toBe('');
  expect(briefing.workflow.limits?.maxAgentAttempts).toBe(1);
  expect(
    briefing.workflow.nodes.find((n) => n.type === 'agent')?.config.includeMemory,
  ).toBe(false);
});

it('runs Motif only on fresh inputs, observes the call cap, and rejects missing sources', async () => {
  localStorage.clear();
  const backend = __setMockBackendForTests();
  const profile = await backend.saveAgentProfile(createDefaultProfile('claude'));
  const template = builtinTemplates().find((t) => t.id === 'motif-briefing')!;
  const workflow = setWorkflowDefaults(
    instantiateTemplateLocal(template, { planning: profile.id }).workflow,
    '/repo',
    '',
  );
  await backend.saveWorkflow(workflow);
  const summary = workflow.nodes.find((n) => n.type === 'agent')!;
  const run = async (
    inputs: Record<string, string>,
    expected = 'succeeded',
  ): Promise<StoredNodeResult[]> => {
    const { runId } = await backend.runWorkflow(workflow.id, inputs);
    await vi.waitFor(
      async () => expect((await backend.getRun(runId))?.status).toBe(expected),
      { timeout: 3500 },
    );
    return backend.getRunResults(runId);
  };
  await expect(
    backend.runWorkflow(workflow.id, { motifGitHub: '../other?query' }),
  ).rejects.toThrow(/owner\/repository/);
  const first = await run({ motifLimit: '1' });
  expect(first.find((r) => r.nodeId === summary.id)?.status).toBe('succeeded');
  for (const [source, reason] of [
    ['', 'No changes'],
    ['acme/pr', '24-hour limit'],
  ] as const) {
    const rows = await run({ motifLimit: '1', motifGitHub: source });
    expect(rows.some((r) => r.stdout.includes(reason))).toBe(true);
    expect(rows.find((r) => r.nodeId === summary.id)?.status).toBe('skipped');
  }
  const rows = await run({ motifWorkflow: 'missing' }, 'failed');
  expect(rows.some((r) => r.error?.includes('unavailable'))).toBe(true);
}, 15000);

it('lets people try a handover or a build failure from pasted text before sharing real data', () => {
  for (const id of ['shift-handover', 'triage-log']) {
    const template = builtinTemplates().find((t) => t.id === id);
    expect(template?.samples?.length ?? 0).toBeGreaterThanOrEqual(2);
    expect(template?.workflow.nodes.map((n) => n.type)).toEqual([
      'start',
      'agent',
      'end',
    ]);
    expect(template?.workflow.nodes[1]?.config.prompt).toContain('{{input.notes}}');
  }
});
