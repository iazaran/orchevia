import { beforeEach, expect, it } from 'vitest';
import { NO_ABILITIES } from './abilities';
import { createDefaultProfile } from './agents';
import { __setMockBackendForTests } from './backend';
import {
  currentSetup,
  readLastChecks,
  runSetupChecks,
  setupChange,
  useSetupCheckStore,
} from './setup-checks';
import type { ToolStatus } from './workflow';

const profile = { ...createDefaultProfile('claude'), id: 'p', extraArgs: ['--secret=x'] };
const tool: ToolStatus = {
  id: 'claude',
  displayName: 'Claude Code',
  installed: true,
  path: '/bin/claude',
  version: '2.0.0',
  catalog: { signedIn: true, accountTag: 'ab12', models: [] },
};
const setup = (
  change: Partial<typeof profile> = {},
  tools: ToolStatus[] = [tool],
): ReturnType<typeof currentSetup> =>
  currentSetup({ ...profile, ...change }, tools, 'cliSettings', NO_ABILITIES);

beforeEach(() => {
  localStorage.clear();
  useSetupCheckStore.setState({ busy: false, session: {}, last: {} });
});

it('names what changed since a check', () => {
  const then = setup();
  expect(setupChange(then, setup())).toBeNull();
  expect(setupChange(then, setup({ name: 'New name', role: 'planning' }))).toBeNull();
  expect(setupChange(then, setup({ model: 'opus' }))).toBe('profile');
  expect(
    setupChange(then, currentSetup(profile, [tool], 'fullAccess', NO_ABILITIES)),
  ).toBe('profile');
  expect(setupChange(then, setup({}, [{ ...tool, version: '2.1.0' }]))).toBe('cli');
  expect(setupChange(then, setup({}, [{ ...tool, installed: false }]))).toBe('cli');
  const other = { ...tool, catalog: { ...tool.catalog!, accountTag: 'cd34' } };
  expect(setupChange(then, setup({}, [other]))).toBe('account');
  const out = { ...tool, catalog: { signedIn: false, models: [] } };
  expect(setupChange(then, setup({}, [out]))).toBe('account');
  expect(
    setupChange(then, setup({ skills: [], allowedTools: [], effort: '' })),
  ).toBeNull();
  const { version: _version, ...unread } = tool;
  void _version;
  expect(setupChange(then, setup({}, [unread]))).toBeNull();
  // Tools that were not looked for yet prove nothing.
  expect(setupChange(then, setup({}, []))).toBeNull();
});

it('keeps the outcome and the time of a check, not its settings', async () => {
  const backend = __setMockBackendForTests();
  backend.checkAgentSetup = (id) =>
    id === 'broken'
      ? Promise.reject(new Error('No such profile'))
      : Promise.resolve({
          profileId: id,
          profileName: id,
          status: 'warning',
          durationMs: 1,
          items: [],
        });
  useSetupCheckStore.setState({
    last: { gone: { setup: setup(), time: '2026-12-01T00:00:00Z', status: 'passed' } },
  });
  await runSetupChecks(
    [
      { id: 'p', setup: setup() },
      { id: 'broken', setup: setup() },
    ],
    ['p', 'broken'],
  );
  const saved = readLastChecks();
  expect(Object.keys(saved)).toEqual(['p']);
  expect(saved.p?.status).toBe('warning');
  expect(setupChange(saved.p!.setup, setup())).toBeNull();
  const text = localStorage.getItem('orchevia.setupChecks.v1') ?? '';
  expect(text).not.toMatch(/secret|claude|ab12/);
  expect(useSetupCheckStore.getState().busy).toBe(false);
});

it('ignores damaged history', () => {
  for (const text of [
    '{',
    'null',
    '[1]',
    '{"p":null}',
    '{"p":{"setup":{"profile":"a"},"time":"never","status":"passed"}}',
    '{"p":{"setup":{"profile":"a"},"time":"2026-12-01T00:00:00Z","status":"great"}}',
  ]) {
    localStorage.setItem('orchevia.setupChecks.v1', text);
    expect(Object.keys(readLastChecks())).toEqual([]);
  }
});
