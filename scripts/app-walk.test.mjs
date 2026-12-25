import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { ALL_DONE, PAGES, SECTIONS, walk } from './app-walk/scenario.mjs';

const steps = readFileSync('scripts/app-walk/scenario.mjs', 'utf8');
const said = [
  ...PAGES.flat(),
  ...SECTIONS.flat(),
  ...[...steps.matchAll(/(?:press|sees)\('([^']+)'/g)].map(([, text]) => text),
];
const seen = said.join(' ') + ' First Workflow succeeded Started';
/** An app that shows every text and has every button at once. */
const app = (changes = {}) => ({
  problems: [],
  look: async () => ({ text: seen, controls: [], touching: [] }),
  press: async () => true,
  shot: async () => {},
  quit: async () => {},
  kill: async () => {},
  ...changes,
});

test('the walk uses words that the app still has', () => {
  const words = (folder) =>
    readdirSync(folder, { recursive: true })
      .filter((name) => /\.tsx?$/.test(name) && !/\.test\./.test(name))
      .map((name) => readFileSync(join(folder, name), 'utf8'))
      .join('\n')
      .replace(/<\/?[a-z]+>/g, ' ')
      .replaceAll('&amp;', '&')
      .replace(/\s+/g, ' ');
  // Results of runs come from the samples and not from the interface.
  const source = words('src') + readFileSync('crates/core/src/templates.rs', 'utf8');
  assert.ok(said.length > 25);
  for (const text of said)
    // One button has a name and a note, another names the steps beside it.
    for (const part of text.split(/ (?=See how it works)|\. Between “|” and “|”$/))
      assert.ok(source.includes(part), part);
  // `ALL_DONE` counts on these.
  assert.ok(source.includes('} steps done`'));
  assert.ok(source.includes('progress.done === progress.total) return null'));
});

test('a walk starts the app twice and quits it each time', async () => {
  const calls = [];
  const open = async () => {
    calls.push('open');
    return app({ quit: async () => calls.push('quit') });
  };
  await walk(open, () => {});
  assert.deepEqual(calls, ['open', 'quit', 'open', 'quit']);
});

test('a walk fails on a crash, touching buttons and errors of the page', async () => {
  for (const [changes, message] of [
    [
      { look: async () => ({ text: 'This view crashed instead of rendering. x' }) },
      /"first start" crashed[^]*On the screen/,
    ],
    [
      { look: async () => ({ text: seen, touching: ['Send | Turn off'] }) },
      /these buttons touch: Send \| Turn off/,
    ],
    [{ problems: ['Refused to connect'] }, /The page reported: Refused to connect/],
    [{ quit: () => Promise.reject(new Error('It stays open')) }, /It stays open/],
  ]) {
    let killed = 0;
    const open = async () => app({ kill: async () => (killed += 1), ...changes });
    await assert.rejects(
      walk(open, () => {}),
      message,
    );
    assert.ok(killed <= 1);
  }
});

test('only a run that did every step well counts', () => {
  const run = (status, rest = 'Steps 4') =>
    `First Workflow ${status} Started 12/24/2026 Took 3s ${rest}`;
  assert.match(run('SUCCEEDED'), ALL_DONE);
  assert.match('Runs\nFirst Workflow\nsucceeded\nStarted', ALL_DONE);
  for (const status of ['FAILED', 'WAITING', 'RUNNING', 'CANCELLED'])
    assert.doesNotMatch(run(status), ALL_DONE);
  assert.doesNotMatch(run('SUCCEEDED', '3 of 4 steps done · 1 skipped'), ALL_DONE);
  assert.doesNotMatch(run('SUCCEEDED', '0 of 1 step done'), ALL_DONE);
  // A card of the list has the same name and status.
  assert.doesNotMatch('First Workflow SUCCEEDED 12/24/2026 · took 3s', ALL_DONE);
});
