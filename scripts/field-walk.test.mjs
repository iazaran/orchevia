import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { standIns } from './app-walk/field/stand-ins.mjs';
import * as words from './app-walk/field/words.mjs';

const modules = readdirSync('scripts/app-walk/field')
  .map((name) => readFileSync(join('scripts/app-walk/field', name), 'utf8'))
  .join('\n');

test('the field walk uses words that the app still has', () => {
  const texts = (folder, kind) =>
    readdirSync(folder, { recursive: true })
      .filter((name) => kind.test(name) && !/\.test\.|(^|\/)tests?(\.rs|\/)/.test(name))
      .map((name) => readFileSync(join(folder, name), 'utf8'))
      .join('\n');
  const source = [
    texts('src', /\.tsx?$|profiles\.json$/),
    texts('crates/core/src', /\.rs$/),
  ]
    .join('\n')
    .replace(/<\/?[a-z]+>/g, ' ')
    .replaceAll('&amp;', '&')
    .replace(/\\\n\s*/g, '')
    .replace(/\s+/g, ' ');
  const groups = Object.values(words).filter((group) => typeof group === 'object');
  const all = groups
    .flatMap((group) => Object.values(group).flat())
    .filter((it) => it !== true && it !== false);
  assert.ok(all.length > 120);
  // These two get their last words from the kind of trigger, and a name that is not theirs.
  const built = [words.TEMPLATES.byItself, words.TEMPLATES.repository];
  assert.deepEqual(
    all.filter((text) => !built.includes(text) && !source.includes(text)),
    [],
  );
  for (const part of [
    'Start by itself: ',
    'When a mail arrives',
    'Repository folder',
    '(required)',
  ])
    assert.ok(source.includes(part), part);
});

test('every case of the comparison has its steps', () => {
  const { cases } = JSON.parse(readFileSync('comparison/cases.json', 'utf8'));
  assert.deepEqual(
    [...modules.matchAll(/test\('([A-D]\d)'/g)].map(([, id]) => id).sort(),
    cases.map(({ id }) => id),
  );
});

test('the stand-ins answer as the walk needs it', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'field-walk-'));
  const ais = await standIns(join(folder, 'programs'), folder);
  t.after(async () => {
    await ais.stop();
    rmSync(folder, { recursive: true });
  });
  const run = (name, args, input = '') =>
    new Promise((done) => {
      const child = execFile(join(folder, 'programs', name), args, (error, out, wrong) =>
        done({ ok: error === null, said: out + wrong }),
      );
      child.stdin.end(input);
    });
  const comment = ['pr', 'comment', '42', '--body', 'Please look at 100.'];

  await ais.loseTheNextAnswer();
  assert.deepEqual(await run('gh', comment), { ok: false, said: 'Post: i/o timeout\n' });
  // It arrived, and GitHub is away until it comes back.
  assert.equal((await ais.comments()).length, 1);
  assert.equal((await run('gh', ['pr', 'view', '42'])).ok, false);
  ais.back();
  const seen = JSON.parse((await run('gh', ['pr', 'view', '42'])).said);
  assert.equal(seen.comments[0].body, 'Please look at 100.');
  assert.equal(seen.headRefOid, 'a'.repeat(40));
  assert.equal(ais.posts().length, 1);

  ais.answer([{ to: ['menu', 'price'], says: 'Twelve euros.' }]);
  const ask = (question) =>
    run('claude', ['-p', '--output-format', 'stream-json', '--verbose'], question);
  assert.match((await ask('What is the price on the menu?')).said, /Twelve euros\./);
  assert.equal((await ask('Something else')).ok, false);
  assert.equal(ais.questions().length, 2);
});
