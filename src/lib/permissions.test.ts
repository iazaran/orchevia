import { describe, expect, it } from 'vitest';
import { createDefaultProfile, type AgentProfile } from './agents';
import shared from '../test/permission-rules.json';
import { createEmptyWorkflow, type NodeConfig, type WorkflowNode } from './workflow';
import {
  ruleText,
  allowedToolsBlocker,
  dormantAllowedTools,
  missingToolGrants,
  permissionDeniedFrom,
  profileGrants,
  profilesLimitingFullAccess,
  profilesWithOwnLevel,
  ruleCovers,
  validateToolRule,
  validateToolRules,
  withAllowedTools,
  workflowAgentProfiles,
} from './permissions';

describe('tool permissions', () => {
  it('reads refused tool calls recorded by the engine', () => {
    const json = JSON.stringify({
      failureKind: 'permissionDenied',
      permissionDenied: {
        profileId: 'prof-1',
        denials: [
          {
            toolName: 'Bash',
            toolUseId: 'toolu_1',
            detail: 'git status',
            rules: ['Bash(git status *)'],
          },
          { toolName: 42 },
        ],
        rules: ['Bash(git status *)'],
      },
    });
    expect(permissionDeniedFrom(json)).toEqual({
      profileId: 'prof-1',
      denials: [
        {
          toolName: 'Bash',
          toolUseId: 'toolu_1',
          detail: 'git status',
          rules: ['Bash(git status *)'],
        },
      ],
      rules: ['Bash(git status *)'],
    });
    expect(permissionDeniedFrom('{}')).toBeNull();
    expect(permissionDeniedFrom('not json')).toBeNull();
    expect(permissionDeniedFrom(undefined)).toBeNull();
  });

  it('validates allow rules like the core', () => {
    for (const rule of [
      'Edit',
      'mcp__claude_ai_Atlassian_Rovo_2',
      'Bash(git status *)',
      'Bash(pnpm test:*)',
      'Read(./src/**)',
      'WebFetch(domain:example.com)',
    ])
      expect(validateToolRule(rule)).toBeNull();
    for (const rule of [
      '',
      ' Edit',
      '-p',
      'Bash(',
      'Bash()',
      'Bash(a, b)',
      'Edit Write',
      'Edit\nWrite',
    ])
      expect(validateToolRule(rule)).toContain('Invalid allowed tool');
    expect(validateToolRule("Bash(curl -H 'Authorization: Bearer x' *)")).toContain(
      'credential',
    );
    const many = Array.from({ length: 65 }, (_, i) => `T${String(i)}`);
    expect(validateToolRules(many, 'Allowed tools')[0]).toBe(
      'Allowed tools can list at most 64 tools.',
    );
  });

  it('knows which rules admit which calls', () => {
    expect(ruleCovers('Bash', 'Bash(git status *)')).toBe(true);
    expect(ruleCovers('mcp__jira', 'mcp__jira__getIssue')).toBe(true);
    expect(ruleCovers('mcp__jira', 'mcp__jira')).toBe(true);
    expect(ruleCovers('mcp__jira', 'mcp__jiraX__getIssue')).toBe(false);
    expect(ruleCovers('Bash(git *)', 'Bash(git status *)')).toBe(true);
    expect(ruleCovers('Bash(git:*)', 'Bash(git status *)')).toBe(true);
    expect(ruleCovers('Bash(git *)', 'Bash(gitk *)')).toBe(false);
    expect(ruleCovers('Bash(git status *)', 'Bash(git *)')).toBe(false);
    expect(ruleCovers('Edit', 'Write')).toBe(false);
    for (const { granted, asked, yes } of shared.covers)
      expect(ruleCovers(granted, asked), `${granted} for ${asked}`).toBe(yes);
  });

  it('adds rules by switching a settings profile to allowed tools', () => {
    const claude = createDefaultProfile('claude');
    const widened = withAllowedTools(claude, ['mcp__jira', 'Bash(git status *)']);
    expect(widened?.permissionLevel).toBe('allowedTools');
    expect(widened?.allowedTools).toEqual(['mcp__jira', 'Bash(git status *)']);
    if (widened === null) throw new Error('expected a widened profile');
    expect(profileGrants(widened, 'mcp__jira')).toBe(true);
    // Already admitted rules are not added twice.
    expect(withAllowedTools(widened, ['mcp__jira'])).toBeNull();
    const broader = withAllowedTools(widened, ['Bash(git status *)', 'Write']);
    expect(broader?.allowedTools).toEqual(['mcp__jira', 'Bash(git status *)', 'Write']);
    // Full access already admits everything; Codex has no allow list.
    expect(
      withAllowedTools({ ...claude, permissionLevel: 'fullAccess' }, ['Write']),
    ).toBeNull();
    expect(withAllowedTools(createDefaultProfile('codex'), ['Write'])).toBeNull();
    // At the settings level the profile itself grants nothing.
    expect(profileGrants({ ...claude, allowedTools: ['Write'] }, 'Write')).toBe(false);
  });

  it('lists declared tools each chosen Claude profile does not grant', () => {
    const settings = {
      ...createDefaultProfile('claude'),
      id: 'p-settings',
      name: 'Impl',
    };
    const full = {
      ...createDefaultProfile('claude'),
      id: 'p-full',
      name: 'Full',
      permissionLevel: 'fullAccess' as const,
    };
    const codex = { ...createDefaultProfile('codex'), id: 'p-codex', name: 'Codex' };
    const workflow = createEmptyWorkflow('Declared');
    const agent = (id: string, config: NodeConfig): WorkflowNode => ({
      id,
      type: 'agent',
      position: { x: 0, y: 0 },
      label: id,
      config: { prompt: 'Work', ...config },
    });
    workflow.nodes.push(
      agent('fetch', { agentProfileId: 'p-settings', requiredTools: ['mcp__jira'] }),
      agent('impl', {
        agentRole: 'implementation',
        requiredTools: ['mcp__jira', 'Bash(git status *)'],
      }),
      agent('free', { agentProfileId: 'p-full', requiredTools: ['Write'] }),
      agent('codex', { agentProfileId: 'p-codex', requiredTools: ['Write'] }),
      agent('none', { agentProfileId: 'p-settings' }),
    );
    const grants = missingToolGrants(workflow, [settings, full, codex], {
      implementation: 'p-settings',
    });
    expect(grants).toHaveLength(1);
    expect(grants[0]?.rules).toEqual(['mcp__jira', 'Bash(git status *)']);
    expect(grants[0]?.nodes).toEqual(['fetch', 'impl']);
    const granted = withAllowedTools(settings, grants[0]?.rules ?? []);
    if (granted === null) throw new Error('expected a widened profile');
    expect(missingToolGrants(workflow, [granted, full, codex], {})).toEqual([]);
  });

  it('leaves profiles whose own arguments set permissions to manual editing', () => {
    const legacy = {
      ...createDefaultProfile('claude'),
      name: 'Legacy',
      extraArgs: ['--allowedTools', 'Read'],
    };
    // Switching it to Allowed tools would fail validation, so nothing is built.
    expect(withAllowedTools(legacy, ['Write'])).toBeNull();
    expect(allowedToolsBlocker(legacy)).toContain(
      "Legacy sets permissions in its extra argument '--allowedTools'",
    );
    expect(allowedToolsBlocker(createDefaultProfile('claude'))).toBeNull();
    expect(allowedToolsBlocker(createDefaultProfile('codex'))).toContain(
      'not a Claude Code profile',
    );
    // A profile bypassing checks through its arguments already grants everything.
    const bypass = {
      ...createDefaultProfile('claude'),
      extraArgs: ['--dangerously-skip-permissions'],
    };
    expect(profileGrants(bypass, 'mcp__jira')).toBe(true);
  });

  it('reports saved rules that switching levels would reactivate', () => {
    const saved = { ...createDefaultProfile('claude'), allowedTools: ['Bash'] };
    expect(dormantAllowedTools(saved)).toEqual(['Bash']);
    expect(dormantAllowedTools({ ...saved, permissionLevel: 'allowedTools' })).toEqual(
      [],
    );
    expect(withAllowedTools(saved, ['mcp__jira'])?.allowedTools).toEqual([
      'Bash',
      'mcp__jira',
    ]);
  });

  it('grants every tool through a full access app default', () => {
    const follows = { ...createDefaultProfile('claude'), id: 'a', name: 'Follows' };
    const restricted = {
      ...createDefaultProfile('claude'),
      id: 'b',
      name: 'Restricted',
      permissionLevel: 'allowedTools' as const,
      allowedTools: ['Edit'],
    };
    const settings = {
      ...createDefaultProfile('codex'),
      id: 'c',
      name: 'Codex',
      permissionLevel: 'cliSettings' as const,
    };
    const full = {
      ...createDefaultProfile('claude'),
      id: 'd',
      name: 'Full',
      permissionLevel: 'fullAccess' as const,
    };
    const custom = { ...createDefaultProfile('custom'), id: 'e', name: 'Custom' };
    expect(profileGrants(follows, 'mcp__jira')).toBe(false);
    expect(profileGrants(follows, 'mcp__jira', 'cliSettings')).toBe(false);
    expect(profileGrants(follows, 'mcp__jira', 'fullAccess')).toBe(true);
    // A profile's own level wins over the app default.
    expect(profileGrants(restricted, 'mcp__jira', 'fullAccess')).toBe(false);
    expect(profileGrants(restricted, 'Edit', 'fullAccess')).toBe(true);
    // Nothing to add to a profile that already has full access.
    expect(withAllowedTools(follows, ['Write'], 'fullAccess')).toBeNull();
    const all = [follows, restricted, settings, full, custom];
    expect(profilesWithOwnLevel(all).map((p) => p.name)).toEqual([
      'Restricted',
      'Codex',
      'Full',
    ]);
    expect(profilesLimitingFullAccess(all).map((p) => p.name)).toEqual([
      'Restricted',
      'Codex',
    ]);
    const workflow = createEmptyWorkflow('Agents');
    const agent = (id: string, config: NodeConfig): WorkflowNode => ({
      id,
      type: 'agent',
      position: { x: 0, y: 0 },
      config: { prompt: 'Work', ...config },
    });
    workflow.nodes.push(
      agent('a1', { agentProfileId: 'a' }),
      agent('a2', { agentProfileId: 'a' }),
      agent('role', { agentRole: 'review' }),
      agent('custom', { agentProfileId: 'e' }),
      agent('missing', { agentProfileId: 'gone' }),
    );
    expect(
      workflowAgentProfiles(workflow, all, { review: 'c' }).map((p) => p.name),
    ).toEqual(['Follows', 'Codex']);
    expect(workflowAgentProfiles(createEmptyWorkflow('None'), all)).toEqual([]);
  });
});

it('says in a few words what a rule allows', () => {
  const texts = {
    Read: 'read files',
    'Bash(python3 *)': 'run “python3” with anything after it',
    'Bash(git status:*)': 'run “git status” with anything after it',
    'Bash(git push origin main)': 'run “git push origin main”',
    Bash: 'run any program',
    mcp__claude_ai_Google_Drive: 'use the app Google Drive',
    mcp__jira__get_issue: 'use get issue of the app jira',
    'mcp__jira__*': 'use the app jira',
    'Read(./notes/**)': 'use Read(./notes/**)',
  };
  for (const [rule, text] of Object.entries(texts)) expect(ruleText(rule)).toBe(text);
});

describe('grants with the abilities allowed in Environment', () => {
  it('counts connectors and the browser allowed for steps as granted', () => {
    const profile: AgentProfile = {
      id: 'p',
      name: 'Follows',
      adapter: 'claude',
      extraArgs: [],
      workingDirMode: 'node',
      defaultTimeoutSecs: 60,
    };
    const abilities = { browser: true, allowedTools: ['mcp__claude_ai_Atlassian_Rovo'] };
    expect(
      profileGrants(profile, 'mcp__claude_ai_Atlassian_Rovo__getJiraIssue', null),
    ).toBe(false);
    expect(
      profileGrants(
        profile,
        'mcp__claude_ai_Atlassian_Rovo__getJiraIssue',
        null,
        abilities,
      ),
    ).toBe(true);
    expect(profileGrants(profile, 'mcp__claude-in-chrome', null, abilities)).toBe(true);
    // A profile at the Claude Code settings level gets the browser, not the connectors.
    const own = { ...profile, permissionLevel: 'cliSettings' as const };
    expect(profileGrants(own, 'mcp__claude_ai_Atlassian_Rovo', null, abilities)).toBe(
      false,
    );
    expect(profileGrants(own, 'mcp__claude-in-chrome', null, abilities)).toBe(true);
  });

  it('keeps the abilities a profile had from the app when it gets its own list', () => {
    const profile: AgentProfile = {
      id: 'p',
      name: 'Follows',
      adapter: 'claude',
      extraArgs: [],
      workingDirMode: 'node',
      defaultTimeoutSecs: 60,
    };
    const abilities = { browser: false, allowedTools: ['mcp__claude_ai_Slack'] };
    // Refused Edit: the new own list would otherwise drop Slack, which only
    // reaches profiles at the app default.
    const next = withAllowedTools(
      profile,
      ['Edit', 'mcp__claude_ai_Slack'],
      null,
      abilities,
    );
    expect(next).toMatchObject({
      permissionLevel: 'allowedTools',
      allowedTools: ['mcp__claude_ai_Slack', 'Edit'],
    });
    expect(
      next === null
        ? false
        : profileGrants(next, 'mcp__claude_ai_Slack', null, abilities),
    ).toBe(true);
    // A profile that already has its own level keeps exactly its own list.
    const own = {
      ...profile,
      permissionLevel: 'allowedTools' as const,
      allowedTools: ['Read'],
    };
    expect(withAllowedTools(own, ['Edit'], null, abilities)?.allowedTools).toEqual([
      'Read',
      'Edit',
    ]);
  });
});
