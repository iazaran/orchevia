import { afterEach, expect, it, vi } from 'vitest';
import levels from './access-levels.json';
import { activityLabel, groupedCode, levelAllows } from './access';
import commands from './paired-commands.json';

const kinds = commands as Record<string, string>;

afterEach(() => {
  vi.resetModules();
});

it('names only commands that a paired browser may send', () => {
  const listed = [...levels.view, ...levels.operate];
  expect(new Set(listed).size).toBe(listed.length);
  for (const command of listed) {
    expect(kinds[command], command).toBeDefined();
    expect(kinds[command], command).not.toBe('local');
  }
});

it('lets a browser that may only view change nothing but its own alerts', () => {
  const writes = Object.keys(kinds).filter((c) => kinds[c] !== 'read');
  expect(writes.filter((command) => levelAllows('view', command)).sort()).toEqual([
    'save_browser_alerts',
    'test_browser_alerts',
  ]);
  // What can change what runs on the computer needs full control. Who answers a
  // conversation is a decision like an approval.
  for (const command of Object.keys(kinds))
    if (/^(save|delete|set|import|generate|reset)_/.test(command))
      expect(levelAllows('operate', command), command).toBe(
        ['save_browser_alerts', 'set_chat_state'].includes(command),
      );
  expect(levelAllows('operate', 'approve_run')).toBe(true);
  expect(levelAllows('view', 'approve_run')).toBe(false);
  expect(levelAllows('full', 'save_workflow')).toBe(true);
  // It only asks Outlook whether a draft that a step wrote is still there.
  expect(levelAllows('operate', 'look_at_reply_draft')).toBe(true);
});

it('describes every action of a browser in words', () => {
  expect(activityLabel('save_workflow')).toBe('Saved: workflow');
  expect(activityLabel('delete_agent_profile')).toBe('Deleted: agent');
  for (const [command, kind] of Object.entries(kinds))
    if (kind !== 'read' && kind !== 'local')
      expect(activityLabel(command), command).toMatch(/^[A-Z][^_]+$/);
  // The name of a command can come from anywhere.
  for (const odd of ['__proto__', 'constructor', 'save___proto__'])
    expect(typeof activityLabel(odd)).toBe('string');
  expect(groupedCode('0123456789abcdef')).toBe('0123 4567 89ab cdef');
});

it('does not ask the computer for what this browser may not do', async () => {
  const backend = await import('./backend');
  const invoke = vi.fn(() => Promise.resolve([]));
  backend.usePairedComputer({
    email: 'me@example.com',
    device: 'PC',
    scope: 'a',
    level: 'view',
    invoke,
    devices: () => undefined,
    recover: () => Promise.resolve(),
    dismiss: () => Promise.resolve(),
    status: () => 'Connected',
    subscribe: () => () => undefined,
  });
  expect([backend.mayRun(), backend.mayEdit()]).toEqual([false, false]);
  await expect(backend.getBackend().deleteWorkflow('a')).rejects.toThrow('“View only”');
  expect(invoke).not.toHaveBeenCalled();
  await backend.getBackend().listWorkflows();
  expect(invoke).toHaveBeenCalledOnce();
  // A copy stays in this browser, so it is no change on the computer.
  await backend.getBackend().saveRunFile('run', '/work/report.md');
  await backend.getBackend().saveTextAs('report.md', '# Report');
  expect(invoke).toHaveBeenCalledTimes(3);
});
