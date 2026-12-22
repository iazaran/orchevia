import { expect, it } from 'vitest';
import pinned from '../test/reader-profiles.json';
import {
  createDefaultProfile,
  createRoleProfile,
  WELL_KNOWN_ROLES,
  type AgentProfile,
} from './agents';
import { prepareSample, readerProfile, readerTools, sampleFor } from './first-result';
import { defaultDrafter, drafterOptions, liveDrafter } from './generation';
import { isFullPath } from './paths';
import { builtinTemplates, instantiateTemplateLocal } from './templates';
import type { ToolStatus } from './workflow';

const claude: ToolStatus = {
  id: 'claude',
  displayName: 'Claude Code',
  installed: true,
  path: '/usr/bin/claude',
  catalog: {
    signedIn: true,
    models: [
      { id: 'opus', label: 'Opus', isDefault: true },
      { id: 'sonnet', label: 'Sonnet', isDefault: false },
    ],
  },
};
const codex: ToolStatus = {
  id: 'codex',
  displayName: 'Codex',
  installed: true,
  path: '/usr/bin/codex',
};

it('offers installed tools it can hold to reading, signed-in ones first', () => {
  expect(readerTools([])).toEqual([]);
  expect(
    readerTools([{ ...codex, id: 'gemini' }, { ...claude, installed: false }, codex]),
  ).toEqual([{ adapter: 'codex', name: 'Codex', signedIn: false }]);
  expect(
    readerTools([
      { ...claude, catalog: { signedIn: false, models: [] } },
      { ...codex, catalog: { signedIn: true, models: [] } },
    ]).map((t) => [t.adapter, t.signedIn]),
  ).toEqual([
    ['codex', true],
    ['claude', false],
  ]);
});

it('makes helpers that only read, as the core checks them', () => {
  const made = (['claude', 'codex'] as const).map((adapter) => {
    const { profile, isNew } = readerProfile(adapter, [], [claude, codex]);
    expect(isNew).toBe(true);
    const { id, ...rest } = profile;
    expect(id).not.toBe('');
    return rest;
  });
  expect(made).toEqual(pinned);
  // Templates never map their steps to it, so setup still makes their helpers.
  expect(WELL_KNOWN_ROLES as readonly string[]).not.toContain(made[0]?.role);
});

it('uses the helper it made again, but never one that was changed', () => {
  const { profile } = readerProfile('claude', [], [claude]);
  const again = (p: AgentProfile): ReturnType<typeof readerProfile> =>
    readerProfile('claude', [p], [claude]);
  expect(again({ ...profile, model: 'opus', name: 'Mine' })).toEqual({
    profile: { ...profile, model: 'opus', name: 'Mine' },
    isNew: false,
  });
  for (const change of [
    { extraArgs: [] },
    { permissionLevel: 'fullAccess' as const },
    { browser: true },
    { executable: '/opt/other' },
    { workingDirMode: 'profile' as const },
  ]) {
    const next = again({ ...profile, ...change });
    expect(next.isNew).toBe(true);
    expect(next.profile.name).not.toBe(profile.name);
  }
});

it('picks the sample from what is known before the click', () => {
  expect(sampleFor(true, '', false)).toBe('explain-project');
  expect(sampleFor(false, '/home/me/shop', true)).toBe('change-report');
  expect(sampleFor(false, '/home/me/notes', false)).toBe('computer-check');
  expect(sampleFor(false, '', true)).toBe('computer-check');
  expect(['/home/me', 'C:\\work', 'shop', '~/shop', ''].map(isFullPath)).toEqual([
    true,
    true,
    false,
    false,
    false,
  ]);
});

it('prepares ordinary workflows that run without more setup', () => {
  for (const id of ['explain-project', 'change-report', 'computer-check'] as const) {
    const template = builtinTemplates().find((t) => t.id === id);
    if (!template) throw new Error(`Missing ${id}`);
    const { workflow, setupNeeded } = instantiateTemplateLocal(template, {
      planning: 'first',
    });
    expect(setupNeeded).toEqual([]);
    expect(workflow.inputs ?? []).toEqual([]);
    const ready = prepareSample(workflow, id, '/home/me/shop', 'second');
    expect(ready.defaults?.repoDir).toBe(
      id === 'computer-check' ? undefined : '/home/me/shop',
    );
    expect(
      ready.nodes.filter((n) => n.type === 'agent').map((n) => n.config.agentProfileId),
    ).toEqual(id === 'explain-project' ? ['second'] : []);
  }
});

it('keeps the reading helper out of drafting', () => {
  const { profile: reader } = readerProfile('claude', [], [claude]);
  const drafting = createRoleProfile('claude', 'workflowGenerator');
  expect(defaultDrafter([reader], ['claude'], 'generate')).toEqual({
    kind: 'new',
    adapter: 'claude',
  });
  expect(defaultDrafter([reader], ['claude'], 'assist')).toEqual({
    kind: 'new',
    adapter: 'claude',
  });
  expect(drafterOptions([reader])).toEqual(drafterOptions([]));
  expect(liveDrafter(`profile:${reader.id}`, [reader])).toBeNull();
  expect(liveDrafter('new:claude', [reader])).not.toBeNull();
  expect(defaultDrafter([reader, drafting], ['claude'], 'generate')).toEqual({
    kind: 'profile',
    id: drafting.id,
  });
  // Other helpers draft as before.
  const own = createDefaultProfile('claude');
  expect(defaultDrafter([reader, own], ['claude'], 'generate')).toEqual({
    kind: 'profile',
    id: own.id,
  });
});
