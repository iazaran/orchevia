import { codexTool, claudeTool } from '../test/cli-models';
import { recommendedModel, effortChoices, modelNotice } from './agents';
import { describe, expect, it } from 'vitest';
import permissionRules from '../test/permission-rules.json';
import profileNameRoles from '../test/profile-name-roles.json';
import {
  adapterFromProfileName,
  roleFromProfileName,
  createDefaultProfile,
  profileInstalled,
  profilePreset,
  resolveRoleDefaults,
  switchProfileAdapter,
  uniqueProfileName,
  profilesForRole,
  effectiveExecutable,
  MODEL_PRESETS,
  referencedVariables,
  renderPromptLenient,
  renderPromptStrict,
  validateProfile,
  speedArgs,
  effortArgs,
  validateSessionProfile,
  type AgentProfile,
  mergeModelSuggestions,
  composeAgentContext,
  structuredOutputConflict,
  hasFullAccess,
  parsePermissionDefault,
  permissionArgs,
  permissionArgument,
  permissionLevelLabel,
  permissionLevels,
  readPermissionDefault,
  withAppDefault,
  agentInstall,
  agentSignIn,
  BUILTIN_ADAPTERS,
  CUSTOM_CLI_PRESETS,
  installIsCommand,
  installNeedsNode,
  presetExecutable,
  presetInstall,
  presetToolId,
  profileFromPreset,
  profileOptionLabel,
  roleLabel,
  suggestedProfiles,
  withRoleFallbacks,
  ROLE_LABELS,
  ROLE_PURPOSES,
  WELL_KNOWN_ROLES,
  type AdapterKind,
} from './agents';

function profile(overrides: Partial<AgentProfile> = {}): AgentProfile {
  return {
    ...createDefaultProfile('claude'),
    ...overrides,
  };
}

describe('agent profiles', () => {
  it('creates sensible claude/codex defaults', () => {
    expect(createDefaultProfile('claude').adapter).toBe('claude');
    expect(createDefaultProfile('codex').adapter).toBe('codex');
    expect(effectiveExecutable(createDefaultProfile('claude'))).toBe('claude');
  });

  it('requests Normal by default without overriding legacy CLI choices', () => {
    expect(createDefaultProfile('claude').speed).toBe('normal');
    expect(createDefaultProfile('codex').speed).toBe('normal');
    expect(createDefaultProfile('custom').speed).toBeUndefined();
    expect(speedArgs(createDefaultProfile('claude'))).toEqual([
      '--settings',
      '{"fastMode":false}',
    ]);
    expect(speedArgs(createDefaultProfile('codex'))).toEqual([
      '-c',
      'service_tier="default"',
    ]);
    for (const [adapter, extraArgs] of [
      ['claude', ['--settings', '{"fastMode":true}']],
      ['claude', ['--settings=my-settings.json']],
      ['codex', ['-c', 'service_tier="fast"']],
      ['codex', ['--config=service_tier=fast']],
      ['codex', ['-cservice_tier=fast']],
      ['codex', ['-c', '"service_tier" = "fast"']],
      ['codex', ['--service-tier', 'fast']],
      ['codex', ['--service-tier=fast']],
    ] as const) {
      const managed = { ...createDefaultProfile(adapter), extraArgs: [...extraArgs] };
      expect(validateProfile(managed).join()).toContain('sets the speed too');
      const legacy = { ...managed, speed: undefined };
      expect(validateProfile(legacy)).toEqual([]);
      expect(speedArgs(legacy)).toEqual([]);
    }
    expect(
      validateProfile({
        ...createDefaultProfile('codex'),
        extraArgs: ['-c', 'model_reasoning_effort="high"'],
      }),
    ).toEqual([]);
    expect(
      validateProfile({ ...createDefaultProfile('gemini'), speed: 'normal' }).join(),
    ).toContain('have a speed to choose');
    expect(
      validateProfile({ ...createDefaultProfile('claude'), speed: 'fast' }).join(),
    ).toContain('model');
    expect(
      validateProfile({
        ...createDefaultProfile('claude'),
        model: 'opus',
        speed: 'fast',
        executable: '/custom',
      }).join(),
    ).toContain('executable');
  });

  it('uses explicit executable overrides', () => {
    expect(effectiveExecutable(profile({ executable: '/usr/local/bin/claude' }))).toBe(
      '/usr/local/bin/claude',
    );
  });

  it('rejects credential-like extra args', () => {
    const errors = validateProfile(profile({ extraArgs: ['--api-key=abc'] }));
    expect(errors.length).toBeGreaterThan(0);
  });

  it('rejects out-of-range timeouts', () => {
    expect(validateProfile(profile({ defaultTimeoutSecs: 0 })).length).toBeGreaterThan(0);
    expect(
      validateProfile(profile({ defaultTimeoutSecs: 99999 })).length,
    ).toBeGreaterThan(0);
  });

  it('requires a directory in profile-dir mode', () => {
    const errors = validateProfile(profile({ workingDirMode: 'profile' }));
    expect(errors.some((e) => e.includes('folder it always works in'))).toBe(true);
  });

  it('accepts a valid profile', () => {
    expect(validateProfile(profile())).toHaveLength(0);
  });

  it('requires an explicit executable for custom CLIs', () => {
    expect(
      validateProfile(
        profile({ adapter: 'custom', speed: undefined, executable: undefined }),
      ).length,
    ).toBeGreaterThan(0);
    expect(
      validateProfile(
        profile({
          adapter: 'custom',
          speed: undefined,
          executable: '/home/user/.local/bin/aichat',
        }),
      ),
    ).toHaveLength(0);
  });

  it('accepts valid effort levels and rejects unknown ones', () => {
    expect(validateProfile(profile({ effort: 'high' }))).toHaveLength(0);
    expect(validateProfile(profile({ effort: 'xhigh' }))).toHaveLength(0);
    expect(validateProfile(profile({ effort: 'ultra' })).length).toBeGreaterThan(0);
    expect(validateProfile(profile({ effort: '  ' })).length).toBeGreaterThan(0);
  });

  it('validates selected CLI skills before saving', () => {
    expect(
      validateProfile(profile({ skills: ['code-review', 'team:style'] })),
    ).toHaveLength(0);
    expect(
      validateProfile(profile({ skills: ['../unsafe'] })).some((e) =>
        e.includes('skill'),
      ),
    ).toBe(true);
    expect(
      validateProfile(profile({ skills: ['review', 'REVIEW'] })).some((e) =>
        e.includes('skill'),
      ),
    ).toBe(true);
    expect(
      validateProfile(
        profile({ adapter: 'custom', skills: ['review'], executable: '/bin/echo' }),
      ).some((e) => e.includes('Skills')),
    ).toBe(true);
  });
});

describe('prompt composition', () => {
  it('bounds Unicode handoffs without changing stored output and refuses incomplete context', () => {
    const stdout = `START${'🙂'.repeat(1000)}END`;
    const rows = [
      {
        id: 1,
        runId: 'r',
        nodeId: 'n',
        status: 'succeeded',
        stdout,
        stderr: '',
        startedAt: '',
      },
    ];
    const text = composeAgentContext('Work', ['n'], 256, rows);
    expect(text).toContain('START');
    expect(text.endsWith('END')).toBe(true);
    expect(text).toContain('context truncated');
    expect(Array.from(text).length).toBeLessThan(420);
    expect(rows[0]!.stdout).toBe(stdout);
    expect(() =>
      composeAgentContext('Work', ['n'], 256, [{ ...rows[0]!, status: 'running' }]),
    ).toThrow('is not there yet');
  });
  it('substitutes workflow and node variables', () => {
    const out = renderPromptLenient('Implement {{ticket.key}} for {{workflow.name}}', {
      'ticket.key': 'DEV-1',
      'workflow.name': 'Shop',
    });
    expect(out).toBe('Implement DEV-1 for Shop');
  });

  it('leaves missing variables in place (lenient)', () => {
    expect(renderPromptLenient('Hi {{name}}', {})).toBe('Hi {{name}}');
  });

  it('errors on missing variables (strict)', () => {
    const result = renderPromptStrict('Hi {{name}}', {});
    expect('error' in result).toBe(true);
  });

  it('supports escaping with backslash', () => {
    expect(renderPromptLenient('\\{{literal}}', {})).toBe('{{literal}}');
  });

  it('lists referenced variables sorted', () => {
    expect(referencedVariables('{{b}} {{a}} {{b}}')).toEqual(['a', 'b']);
  });

  it('does not collect escaped placeholders', () => {
    expect(referencedVariables('\\{{a}} {{b}}')).toEqual(['b']);
  });

  it('scans placeholders exactly like the core renderer', () => {
    // Each `{{` closes at the first `}}`; malformed names are skipped whole.
    expect(referencedVariables('{{{{x}}}} {{ a b }} {{ node.a.output }}')).toEqual([
      'node.a.output',
    ]);
    expect(referencedVariables(`{{${'a'.repeat(129)}}} {{open`)).toEqual([]);
  });

  it('merges presets with user-taught models without duplicates', () => {
    expect(mergeModelSuggestions(['opus', 'fable'], ['FABLE', 'my-model', ''])).toEqual([
      'opus',
      'fable',
      'my-model',
    ]);
  });

  it('offers model suggestions for every adapter (field stays free-form)', () => {
    for (const adapter of ['claude', 'codex', 'custom'] as AdapterKind[]) {
      expect(Array.isArray(MODEL_PRESETS[adapter])).toBe(true);
    }
    expect(MODEL_PRESETS.claude.length).toBeGreaterThan(0);
    expect(MODEL_PRESETS.codex.length).toBeGreaterThan(0);
  });
});

describe('recommendations', () => {
  it('labels reasoning levels without changing the CLI arguments', () => {
    const codex = profile({
      name: 'Builder',
      adapter: 'codex',
      model: 'gpt-6.3-astra',
      effort: 'xhigh',
    });
    expect(profileOptionLabel(codex)).toBe(
      'Builder (Codex · gpt-6.3-astra) · Extra High (xhigh)',
    );
    expect(effortArgs(codex)).toEqual(['-c', 'model_reasoning_effort="xhigh"']);
    // A newer Codex has its own options for both.
    const takes = { effort: true, serviceTier: true };
    expect(effortArgs(codex, takes)).toEqual(['--effort', 'xhigh']);
    expect(effortArgs(codex, { ...takes, effort: false })[0]).toBe('-c');
    const normal = { ...codex, speed: 'normal' as const };
    expect(speedArgs(normal, takes)).toEqual(['--service-tier', 'default']);
    expect(speedArgs({ ...normal, speed: 'fast' }, takes)).toEqual([
      '--service-tier',
      'fast',
    ]);
    expect(speedArgs(normal, { ...takes, serviceTier: false })[0]).toBe('-c');
    expect(effortArgs(profile({ effort: 'max' }))).toEqual(['--effort', 'max']);
    expect(effortArgs(profile({ adapter: 'muse', effort: 'ultra' }))).toEqual([
      '--reasoning-effort',
      'ultra',
    ]);
    expect(effortArgs(profile({ adapter: 'antigravity', effort: 'high' }))).toEqual([
      '--effort',
      'high',
    ]);
    expect(effortArgs(profile({ adapter: 'gemini', effort: 'high' }))).toEqual([]);
    expect(effortArgs(profile({ adapter: 'codex' }))).toEqual([]);
  });

  it('keeps native effort order, aliases, incompatible saved choices and CLI defaults separate', () => {
    const p = { ...createDefaultProfile('codex'), effort: 'persistent' };
    expect(effortChoices(p, codexTool.catalog).map((e) => e.value)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
      'ultra',
      'persistent',
    ]);
    expect(validateProfile(p, codexTool.catalog)).toEqual([]);
    expect(
      validateProfile(
        { ...p, extraArgs: ['--config', 'model_reasoning_effort="low"'] },
        codexTool.catalog,
      )[0],
    ).toContain('Remove it there');
    for (const extraArgs of [['--effort', 'low'], ['--effort=low']])
      expect(validateProfile({ ...p, extraArgs }, codexTool.catalog)[0]).toContain(
        'Remove it there',
      );
    expect(
      validateProfile({
        ...p,
        effort: undefined,
        extraArgs: ['-cmodel_reasoning_effort="low"'],
      }),
    ).toEqual([]);
    const saved = { ...createDefaultProfile('claude'), model: 'opus', effort: 'xhigh' };
    expect(validateProfile(saved, claudeTool.catalog)[0]).toContain('model');
    expect(saved.effort).toBe('xhigh');
    expect(effortChoices(saved, claudeTool.catalog).map((e) => e.value)).toEqual([
      'low',
      'medium',
      'high',
      'max',
    ]);
    expect(validateProfile({ ...saved, effort: 'max' }, claudeTool.catalog)).toEqual([]);
    expect(
      validateProfile(
        { ...saved, model: 'haiku', effort: 'high' },
        claudeTool.catalog,
      )[0],
    ).toContain('model');
    expect(effortChoices(createDefaultProfile('gemini'))).toEqual([]);
    expect(
      validateProfile({ ...createDefaultProfile('gemini'), effort: 'low' })[0],
    ).toContain('does not know that level');
    expect(
      switchProfileAdapter(p, 'claude', { isNew: false, knownModels: [], existing: [] })
        .effort,
    ).toBeUndefined();
  });
  it('uses the refreshed list for this executable, never a preset or signed-out list', () => {
    const old = {
      ...codexTool,
      catalog: {
        signedIn: true,
        models: [{ id: 'gpt-6.2-sol', label: 'Sol', isDefault: true }],
      },
    };
    expect(recommendedModel('codex', 'planning', [old])).toBe('gpt-6.2-sol');
    expect(recommendedModel('codex', 'planning', [codexTool])).toBe('gpt-6.3-astra');
    expect(
      recommendedModel('codex', 'planning', [
        { ...old, catalog: { ...old.catalog, signedIn: false } },
      ]),
    ).toBeUndefined();
    expect(recommendedModel('claude', 'deepReview', [])).toBeUndefined();
    expect(
      modelNotice(
        { ...createDefaultProfile('codex'), model: 'gpt-6.3-astra' },
        old.catalog,
      ),
    ).toContain('Update');
  });

  it('suggests a model for the job on each CLI without replacing a custom choice', () => {
    const saved = {
      ...createDefaultProfile('claude'),
      name: 'My planner',
      role: 'planning',
      model: 'custom',
    };
    const adapters = ['claude', 'codex', 'gemini', 'opencode'] as const;
    const made = suggestedProfiles(
      [saved],
      adapters,
      WELL_KNOWN_ROLES,
      [saved],
      [codexTool, claudeTool],
    );
    expect(made).toHaveLength(adapters.length * WELL_KNOWN_ROLES.length - 1);
    expect(suggestedProfiles([saved, ...made], adapters)).toEqual([]);
    expect(saved.model).toBe('custom');
    for (const p of made) {
      expect(validateProfile(p)).toEqual([]);
      expect(p.name).toContain(` — ${roleLabel(p.role ?? '')}`);
      expect(p.defaultTimeoutSecs).toBe(3600);
      expect(p.workingDirMode).toBe('node');
      expect(p.skills).toEqual([]);
      if (p.adapter === 'codex' || p.adapter === 'claude') {
        expect(p.effort).toBeUndefined();
        expect(MODEL_PRESETS[p.adapter]).toContain(p.model);
      } else expect(p.effort).toBeUndefined();
      if (p.adapter === 'codex')
        expect(p.model).toBe(
          p.role === 'generalPurpose' || p.role === 'fastReview'
            ? 'gpt-6.2-sol'
            : 'gpt-6.3-astra',
        );
      if (p.adapter === 'gemini') expect(p.model).toBeUndefined();
      if (p.adapter === 'opencode') expect(p.model).toBeUndefined();
    }
    expect(made.find((p) => p.name === 'Claude Code — Researcher')?.model).toBe('fable');
    expect(made.find((p) => p.name === 'Claude Code — Analyst')?.model).toBe('opus');
    const sorted = profilesForRole(made, 'planning');
    expect(sorted.slice(0, 3).map(profileOptionLabel)).toEqual([
      'Codex — Planner (gpt-6.3-astra)',
      'Gemini CLI — Planner (its usual model)',
      'OpenCode — Planner (its usual model)',
    ]);
    expect(new Set(sorted)).toEqual(new Set(made));
  });
});

describe('more AI CLIs', () => {
  it('prefills valid Custom CLI profiles, with the prompt last', () => {
    const ids = CUSTOM_CLI_PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(
      expect.arrayContaining(['ollama', 'llm', 'crush', 'droid', 'vibe', 'kimi', 'grok']),
    );
    for (const preset of CUSTOM_CLI_PRESETS) {
      const profile = profileFromPreset(preset);
      expect(validateProfile(profile), preset.id).toEqual([]);
      expect(profile.adapter).toBe('custom');
      expect(preset.install).not.toMatch(/sudo/);
    }
    const lms = CUSTOM_CLI_PRESETS.find((preset) => preset.executable === 'lms');
    if (!lms) throw new Error('Missing LM Studio CLI');
    expect(profileFromPreset(lms).extraArgs).toEqual(['chat', 'orchevia', '-p']);
    expect(lms.textOnly).toBe(true);
    expect(installIsCommand(lms.install)).toBe(false);
    // Ollama needs no account and keeps the model in its own arguments.
    expect(CUSTOM_CLI_PRESETS.find((p) => p.id === 'ollama')?.extraArgs[0]).toBe('run');
  });

  it('installs Click with ShellGPT even when Typer no longer brings it in', () => {
    const sgpt = CUSTOM_CLI_PRESETS.find((p) => p.executable === 'sgpt');
    if (!sgpt) throw new Error('Missing ShellGPT profile');
    for (const system of ['linux', 'macos', 'windows'] as const) {
      expect(presetInstall(sgpt, system)).toBe('uv tool install --with click shell-gpt');
    }
  });

  it('keeps option-like questions after the argument delimiter', () => {
    for (const executable of ['aichat', 'sgpt']) {
      const preset = CUSTOM_CLI_PRESETS.find((p) => p.executable === executable);
      if (!preset) throw new Error(executable);
      expect(installIsCommand(preset.install)).toBe(true);
      expect(profileFromPreset(preset).extraArgs).toEqual(
        executable === 'aichat'
          ? ['--no-stream', '--']
          : ['--no-md', '--no-cache', '--no-functions', '--'],
      );
    }
  });

  it('shows no command for a Unix shell on Windows', () => {
    const windows = [
      ...BUILTIN_ADAPTERS.map((id) => agentInstall(id, 'windows')),
      ...CUSTOM_CLI_PRESETS.map((preset) => presetInstall(preset, 'windows')),
    ];
    for (const install of windows) {
      expect(install).not.toMatch(/curl|bash|\| sh/);
      expect(install.trim()).not.toBe('');
    }
    expect(installIsCommand(agentInstall('claude', 'windows'))).toBe(true);
    expect(installIsCommand(agentInstall('opencode', 'windows'))).toBe(false);
    // PowerShell blocks the script that plain `npm` starts there.
    expect(agentInstall('codex', 'windows')).toBe('npm.cmd install -g @openai/codex');
    expect(agentInstall('codex', 'linux')).toBe('npm install -g @openai/codex');
    for (const install of windows) expect(install).not.toMatch(/^(npm|npx) /);
    expect(installNeedsNode(agentInstall('codex', 'windows'))).toBe(true);
    expect(installIsCommand(agentInstall('codex', 'windows'))).toBe(true);
    expect(installNeedsNode(agentInstall('codex', 'macos'))).toBe(true);
    expect(installNeedsNode(agentInstall('claude', 'windows'))).toBe(false);
    expect(agentSignIn('codex', 'windows')).toContain('`codex.cmd login`');
    expect(agentSignIn('codex', null)).toBe('Run `codex login` in a terminal.');
    for (const preset of CUSTOM_CLI_PRESETS)
      expect(presetInstall(preset, 'macos')).toBe(preset.install);
  });

  it('shows no command of one system while the system is not known', () => {
    for (const id of BUILTIN_ADAPTERS)
      expect(agentInstall(id, null)).not.toMatch(/curl|bash|irm|iex/);
    for (const preset of CUSTOM_CLI_PRESETS)
      expect(presetInstall(preset, null)).not.toMatch(/curl|bash/);
    expect(installIsCommand(agentInstall('claude', null))).toBe(false);
    expect(installIsCommand(agentInstall('codex', null))).toBe(true);
  });

  it('runs a preset under the name it was found by', () => {
    const cursor = CUSTOM_CLI_PRESETS.find((p) => p.alternatives.includes('agent'));
    expect(cursor).toBeDefined();
    if (cursor === undefined) return;
    const found = (path: string): { id: string; installed: boolean; path: string }[] => [
      { id: presetToolId(cursor), installed: true, path },
    ];
    expect(profileFromPreset(cursor, found('/usr/local/bin/agent')).executable).toBe(
      'agent',
    );
    expect(presetExecutable(cursor, found('C:\\Tools\\Agent.EXE'))).toBe('agent');
    expect(presetExecutable(cursor, found(`/usr/bin/${cursor.executable}`))).toBe(
      cursor.executable,
    );
    expect(profileFromPreset(cursor).executable).toBe(cursor.executable);
    // The profile made this way reads as installed; one on the preset's own
    // name does not, since only the older name is here (as the core finds).
    expect(
      profileInstalled(profileFromPreset(cursor, found('/x/agent')), found('/x/agent')),
    ).toBe(true);
    expect(profileInstalled(profileFromPreset(cursor), found('/x/agent'))).toBe(false);
    expect(
      profileInstalled(
        profileFromPreset(cursor, found('/x/agent')),
        found(`/x/${cursor.executable}`),
      ),
    ).toBeNull();
    expect(
      profileInstalled(profileFromPreset(cursor), [
        { id: presetToolId(cursor), installed: true },
      ]),
    ).toBe(true);
  });
});

describe('profile names and switching CLIs', () => {
  it('never offers a name another profile uses', () => {
    const codex = createDefaultProfile('codex');
    expect(uniqueProfileName('Codex — Thorough reviewer', [codex])).toBe(
      'Codex — Thorough reviewer (2)',
    );
    expect(
      uniqueProfileName(' codex — thorough REVIEWER ', [
        codex,
        { id: 'x', name: 'Codex — Thorough reviewer (2)' },
      ]),
    ).toBe('codex — thorough REVIEWER (3)');
    // A profile keeps its own name.
    expect(uniqueProfileName(codex.name, [codex], codex.id)).toBe(codex.name);
    // Suggestions are named apart from the profiles here and each other.
    const existing = [
      { ...createDefaultProfile('claude'), name: 'Claude Code — Writer' },
    ];
    const names = suggestedProfiles(existing, ['claude']).map((p) => p.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).not.toContain('Claude Code — Writer');
  });

  it('keeps only what the new CLI can use when the CLI changes', () => {
    const form = {
      ...createDefaultProfile('claude'),
      model: 'opus',
      executable: '/opt/claude',
      extraArgs: ['--verbose'],
      skills: ['pdf'],
      browser: true,
    };
    const moved = switchProfileAdapter(form, 'codex', {
      isNew: true,
      knownModels: ['gpt-6.2-sol'],
      existing: [createDefaultProfile('codex')],
    });
    expect(moved).toMatchObject({ adapter: 'codex', extraArgs: [], skills: [] });
    expect(moved.model).toBeUndefined();
    expect(moved.executable).toBeUndefined();
    expect(moved.browser).toBeUndefined();
    // Its generated name follows the CLI, apart from the profiles here.
    expect(moved.name).toBe('Codex — Maker');
    // Clearing the role must not imply a review job when switching providers.
    const taken = switchProfileAdapter({ ...form, role: undefined }, 'codex', {
      isNew: true,
      knownModels: [],
      existing: [{ id: 'plain', name: 'Codex' }],
    });
    expect(taken.name).toBe('Codex (2)');
    expect(taken.role).toBeUndefined();
    // A model the new CLI lists stays; a name the user typed stays.
    const kept = switchProfileAdapter({ ...form, name: 'My maker' }, 'gemini', {
      isNew: true,
      knownModels: ['opus'],
      existing: [],
    });
    expect(kept.model).toBe('opus');
    expect(kept.name).toBe('My maker');
    // A saved profile keeps its name.
    expect(
      switchProfileAdapter(form, 'codex', { isNew: false, knownModels: [], existing: [] })
        .name,
    ).toBe('Claude Code — Maker');
  });
});

describe('role defaults on this computer', () => {
  const tools = [
    { id: 'claude', installed: true },
    { id: 'codex', installed: false },
    { id: 'cli-aider', installed: true },
  ];
  const make = (
    id: string,
    adapter: AdapterKind,
    role: string,
    executable?: string,
  ): AgentProfile => ({
    ...createDefaultProfile(adapter),
    id,
    role,
    ...(executable === undefined ? {} : { executable }),
  });

  it('finds the tool that says whether a profile can run', () => {
    expect(profileInstalled(make('a', 'claude', 'implementation'), tools)).toBe(true);
    expect(profileInstalled(make('b', 'codex', 'deepReview'), tools)).toBe(false);
    expect(profileInstalled(make('c', 'custom', 'writer', 'aider'), tools)).toBe(true);
    // A program Agents does not look for is neither found nor missing.
    expect(profileInstalled(make('d', 'custom', 'writer', 'my-cli'), tools)).toBeNull();
    expect(
      profileInstalled(make('e', 'claude', 'writer', '/opt/claude'), tools),
    ).toBeNull();
    // Nor is a CLI before Agents has looked for it.
    expect(profileInstalled(make('f', 'gemini', 'writer'), tools)).toBeNull();
  });

  it('prefers installed profiles like the core', () => {
    // Mirrors Rust `role_defaults_prefer_profiles_whose_cli_is_installed`.
    const profiles = [
      make('gone', 'codex', 'implementation'),
      make('here', 'claude', 'implementation'),
      make('gone-pen', 'codex', 'writer'),
      make('any', 'claude', 'generalPurpose'),
    ];
    const installed = (p: AgentProfile): boolean => p.adapter !== 'codex';
    const map = resolveRoleDefaults(profiles, {}, installed);
    expect(map.implementation).toBe('here');
    expect(map.writer).toBe('here');
    const none = resolveRoleDefaults(profiles, {}, () => false);
    expect(none.implementation).toBe('gone');
    expect(none.writer).toBe('gone-pen');
    expect(
      resolveRoleDefaults(profiles, { implementation: 'gone' }, installed).implementation,
    ).toBe('gone');
  });
});

describe('roles for every kind of work', () => {
  it('labels and describes every well-known role', () => {
    for (const role of WELL_KNOWN_ROLES) {
      expect(ROLE_LABELS[role]).not.toBe('');
      expect(ROLE_PURPOSES[role]).toMatch(/\.$/);
    }
    expect(roleLabel('writer')).toBe('Writer');
    expect(roleLabel('custom-role')).toBe('custom-role');
  });

  it('falls back to the Maker until a profile takes a new role', () => {
    expect(withRoleFallbacks({ implementation: 'maker', writer: 'pen' })).toEqual({
      implementation: 'maker',
      writer: 'pen',
      researcher: 'maker',
      analyst: 'maker',
      designer: 'maker',
    });
    expect(withRoleFallbacks({ generalPurpose: 'any' })).toMatchObject({
      designer: 'any',
    });
    // Code roles never borrow another role's profile.
    expect(withRoleFallbacks({ implementation: 'maker' })).not.toHaveProperty(
      'deepReview',
    );
  });

  it('suggests a profile for each uncovered kind of work on the installed CLI', () => {
    const maker = { ...createDefaultProfile('claude'), role: 'implementation' };
    const suggested = suggestedProfiles([maker], ['claude']);
    expect(suggested.map((p) => p.role)).toEqual(
      WELL_KNOWN_ROLES.filter((r) => r !== 'implementation'),
    );
    expect(suggested.find((p) => p.role === 'designer')).toMatchObject({
      adapter: 'claude',
      name: 'Claude Code — Designer',
    });
    expect(suggestedProfiles([...suggested, maker], ['claude'])).toEqual([]);
  });

  it('shows a profile with its CLI and model', () => {
    expect(
      profileOptionLabel({
        ...createDefaultProfile('claude'),
        name: 'Pen',
        model: 'opus',
      }),
    ).toBe('Pen (Claude Code · opus)');
    expect(profileOptionLabel({ ...createDefaultProfile('codex'), name: 'Art' })).toBe(
      'Art (Codex)',
    );
  });
});

it('rejects alternative Claude session selectors on managed nodes', () => {
  for (const flag of ['--from-pr', '--from-pr=123', '--teleport', '--teleport=other'])
    expect(validateSessionProfile(profile({ extraArgs: [flag] }))).toHaveLength(1);
});

it('rejects a speed option that Codex takes only for a new conversation', () => {
  const codex = profile({ adapter: 'codex', extraArgs: ['--service-tier=fast'] });
  expect(validateSessionProfile(codex)).toHaveLength(1);
});

it('mirrors native structured-output conflicts for ordinary Agent nodes', () => {
  const claude = createDefaultProfile('claude');
  expect(structuredOutputConflict(claude)).toBeNull();
  expect(
    structuredOutputConflict({ ...claude, extraArgs: ['--output-format', 'json'] }),
  ).toContain("'--output-format'");
  expect(
    structuredOutputConflict({ ...claude, extraArgs: ['--output-format=text'] }),
  ).toContain('no token or cost data, and refused tool calls go undetected');
  const codex = createDefaultProfile('codex');
  expect(
    structuredOutputConflict({ ...codex, extraArgs: ['--sandbox', 'read-only'] }),
  ).toBeNull();
  expect(structuredOutputConflict({ ...codex, extraArgs: ['--json'] })).not.toBeNull();
  expect(structuredOutputConflict({ ...codex, extraArgs: ['--json'] })).not.toContain(
    'refused',
  );
  expect(
    structuredOutputConflict({
      ...createDefaultProfile('custom'),
      extraArgs: ['--json'],
    }),
  ).toBeNull();
  expect(
    structuredOutputConflict({ ...claude, extraArgs: ['--input-format', 'stream-json'] }),
  ).toContain('passed as an argument');
});

describe('profile permissions', () => {
  it('reads a missing setting as the app default, the CLI settings until chosen', () => {
    const legacy = createDefaultProfile('claude');
    expect(legacy.permissionLevel).toBeUndefined();
    expect(permissionArgs(legacy)).toEqual([]);
    expect(validateProfile(legacy)).toEqual([]);
    expect(hasFullAccess(legacy)).toBe(false);
    for (const appDefault of [null, 'cliSettings'] as const) {
      const resolved = withAppDefault(legacy, appDefault);
      expect(resolved.permissionLevel).toBe('cliSettings');
      expect(permissionArgs(resolved)).toEqual([]);
    }
    expect(permissionLevelLabel('claude', undefined)).toBe(
      'As for all my AIs (as set in the program, not chosen yet)',
    );
    expect(permissionLevelLabel('codex', 'appDefault', 'fullAccess')).toBe(
      'As for all my AIs (full access)',
    );
  });

  it('resolves the app default like the core (with_app_default)', () => {
    const full = (p: AgentProfile): AgentProfile => withAppDefault(p, 'fullAccess');
    const claude = createDefaultProfile('claude');
    expect(permissionArgs(full(claude))).toEqual([
      '--permission-mode',
      'bypassPermissions',
    ]);
    expect(hasFullAccess(full(claude))).toBe(true);
    expect(permissionArgs(full(createDefaultProfile('codex')))).toEqual([
      '--dangerously-bypass-approvals-and-sandbox',
    ]);
    // Explicit levels are the profile's own choice.
    for (const level of ['cliSettings', 'allowedTools', 'fullAccess'] as const)
      expect(full({ ...claude, permissionLevel: level }).permissionLevel).toBe(level);
    // Own permission arguments and Custom CLIs keep their own behaviour.
    const ownFlags = { ...claude, extraArgs: ['--permission-mode', 'acceptEdits'] };
    expect(validateProfile(ownFlags)).toEqual([]);
    expect(full(ownFlags).permissionLevel).toBe('cliSettings');
    const custom = { ...createDefaultProfile('custom'), executable: '/usr/bin/aichat' };
    expect(validateProfile(custom)).toEqual([]);
    expect(full(custom).permissionLevel).toBe('cliSettings');
    // Only the two app-wide levels parse (Rust parse_permission_default).
    expect(parsePermissionDefault('fullAccess')).toBe('fullAccess');
    expect(parsePermissionDefault('cliSettings')).toBe('cliSettings');
    for (const value of ['allowedTools', 'appDefault', '', 'FullAccess']) {
      expect(() => parsePermissionDefault(value)).toThrow(
        'Agent permissions must be cliSettings or fullAccess.',
      );
      expect(readPermissionDefault(value)).toBeNull();
    }
    expect(readPermissionDefault(null)).toBeNull();
  });

  it('maps each level to the same flags as the core adapter', () => {
    const claude = profile({
      permissionLevel: 'allowedTools',
      allowedTools: ['mcp__claude_ai_Atlassian_Rovo_2', 'Bash(git status *)', 'Edit'],
    });
    expect(validateProfile(claude)).toEqual([]);
    expect(permissionArgs(claude)).toEqual([
      '--allowedTools',
      'mcp__claude_ai_Atlassian_Rovo_2,Bash(git status *),Edit',
    ]);
    expect(permissionArgs({ ...claude, permissionLevel: 'fullAccess' })).toEqual([
      '--permission-mode',
      'bypassPermissions',
    ]);
    const codex = {
      ...createDefaultProfile('codex'),
      permissionLevel: 'fullAccess' as const,
    };
    expect(permissionArgs(codex)).toEqual(['--dangerously-bypass-approvals-and-sandbox']);
    expect(permissionLevels('codex')).toEqual([
      'appDefault',
      'cliSettings',
      'fullAccess',
    ]);
    expect(permissionLevels('custom')).toEqual(['appDefault']);
  });

  it('mirrors the core permission validation messages', () => {
    expect(validateProfile(profile({ permissionLevel: 'allowedTools' }))).toEqual([
      'Name at least one thing it may use.',
    ]);
    expect(
      validateProfile(
        profile({
          permissionLevel: 'allowedTools',
          allowedTools: ['Edit', 'Edit', '--dangerously-skip-permissions'],
        }),
      ),
    ).toEqual([
      "Duplicate allowed tool 'Edit'.",
      "Invalid allowed tool '--dangerously-skip-permissions'. Use a tool name such as Edit, mcp__server, or Bash(git *).",
    ]);
    expect(
      validateProfile(
        profile({
          permissionLevel: 'fullAccess',
          extraArgs: ['--permission-mode', 'acceptEdits'],
        }),
      ),
    ).toEqual([
      "The option '--permission-mode' sets what it may do too. Remove it, or choose the settings of the program.",
    ]);
    // At the default level the user's own permission flags stay allowed.
    expect(
      validateProfile(profile({ extraArgs: ['--permission-mode', 'acceptEdits'] })),
    ).toEqual([]);
    const codex = createDefaultProfile('codex');
    expect(
      validateProfile({
        ...codex,
        permissionLevel: 'allowedTools',
        allowedTools: ['Edit'],
      }),
    ).toEqual([
      '“Also what I name” works only with Claude Code.',
      'Codex has no tool allow-list. Use Codex settings or Full access.',
    ]);
    expect(
      validateProfile({
        ...createDefaultProfile('custom'),
        executable: '/usr/local/bin/aichat',
        permissionLevel: 'fullAccess',
      }),
    ).toEqual(['Only Claude Code and Codex let Orchevia choose what they may do.']);
  });

  it('recognises full access set through extra arguments', () => {
    expect(
      hasFullAccess(profile({ extraArgs: ['--dangerously-skip-permissions'] })),
    ).toBe(true);
    expect(
      hasFullAccess(profile({ extraArgs: ['--permission-mode', 'bypassPermissions'] })),
    ).toBe(true);
    const codex = createDefaultProfile('codex');
    expect(
      hasFullAccess({ ...codex, extraArgs: ['--sandbox', 'danger-full-access'] }),
    ).toBe(true);
    expect(hasFullAccess({ ...codex, extraArgs: ['--sandbox', 'workspace-write'] })).toBe(
      false,
    );
  });

  it('reads own options that set permissions like the engine', () => {
    for (const one of permissionRules.arguments) {
      const about = one.args.join(' ');
      const own: AgentProfile = {
        ...createDefaultProfile(one.adapter as AdapterKind),
        extraArgs: one.args,
      };
      expect(hasFullAccess(own), about).toBe(one.full);
      expect(permissionArgument(own), about).toBe(one.sets);
      // Its own option stays in charge, also when all AIs may do everything.
      expect(withAppDefault(own, 'fullAccess').permissionLevel, about).toBe(
        one.sets === null ? 'fullAccess' : 'cliSettings',
      );
    }
  });
});

describe('helper names (mirror of agents.rs)', () => {
  it('say the role they serve, as Rust reads them', () => {
    for (const [name, role] of profileNameRoles.cases as [string, string | null][]) {
      expect(roleFromProfileName(name), name).toBe(role);
    }
  });
  it('say the CLI they run on, including names from before v0.5.2', () => {
    expect(adapterFromProfileName('Claude Code — Analyst')).toBe('claude');
    expect(adapterFromProfileName('Claude — Implementation')).toBe('claude');
    expect(adapterFromProfileName('Codex — Deep review')).toBe('codex');
    expect(adapterFromProfileName('Analyst')).toBeNull();
    expect(adapterFromProfileName('Nobody — Analyst')).toBeNull();
  });
});

it('keeps profile fit hints short and suitable for a draft', () => {
  const p = createDefaultProfile('claude');
  expect(validateProfile({ ...p, bestFor: 'Summarizing customer interviews' })).toEqual(
    [],
  );
  for (const bestFor of ['a\nb', 'API_KEY=value', '🙂'.repeat(161)])
    expect(validateProfile({ ...p, bestFor }).join()).toContain('Best for');
});

it('recognizes a text-only preset by program name without inferring that a pinned path exists', () => {
  const pinned = { ...createDefaultProfile('custom'), executable: '/apps/Ollama.EXE' };
  expect(profilePreset(pinned)?.textOnly).toBe(true);
  expect(profileInstalled(pinned, [{ id: 'cli-ollama', installed: true }])).toBeNull();
  const p = createDefaultProfile('codex');
  expect(
    validateProfile({
      ...p,
      bestFor: 'Task-based planning for a secretary and password-reset emails',
    }),
  ).toEqual([]);
  expect(validateProfile({ ...p, bestFor: 'sk-1234567890abcdef' }).join()).toContain(
    'Best for',
  );
});
