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
const seen = said.join(' ') + ' 5 of 5 steps done';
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
    // One button has a name and a note, which come from two places.
    for (const part of text.split(/ (?=See how it works)/))
      assert.ok(source.includes(part), part);
  assert.ok(source.includes('} steps done`'));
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
  for (const good of ['100% 5 of 5 steps done', '12 of 12 steps done Steps'])
    assert.match(good, ALL_DONE);
  for (const bad of ['0 of 0', '4 of 5', '1 of 11', '5 of 5'])
    assert.doesNotMatch(`100% ${bad} steps done · 1 failed`, ALL_DONE);
});
