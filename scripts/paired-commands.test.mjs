import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import commands from '../src/lib/paired-commands.json' with { type: 'json' };

test('every desktop command has an explicit paired browser policy and route', () => {
  const source = readFileSync('src/lib/backend.ts', 'utf8');
  const native = readFileSync('src-tauri/src/connection/dispatch.rs', 'utf8');
  const ui = [...source.matchAll(/this\.invoke\(\s*'(\w+)'/g)].map((m) => m[1]);
  const routes = [...native.matchAll(/"(\w+)"\s*=>/g)].map((m) => m[1]);
  // About the browser that asks. paired.rs answers them itself, and the app
  // never sends them.
  const own = [
    'browser_access',
    'browser_alerts',
    'save_browser_alerts',
    'test_browser_alerts',
  ];
  const special = ['run_workflow', 'run_form', 'start_form', ...own];
  assert.deepEqual(
    new Set([...ui, 'browse_folder', 'run_form', 'start_form', ...own]),
    new Set(Object.keys(commands)),
  );
  assert.deepEqual(
    new Set([...routes, ...special]),
    new Set(Object.keys(commands).filter((k) => commands[k] !== 'local')),
  );
  for (const [cmd, kind] of Object.entries(commands)) {
    if (!['read', 'local', 'live', 'limited'].includes(kind))
      assert.equal(commands[kind], 'read', cmd);
  }
  for (const cmd of [
    'quit_app',
    'workspace_action',
    'install_update',
    'save_text_as',
    'read_project_file',
    'save_project_file',
  ])
    assert.equal(commands[cmd], 'local');
});
