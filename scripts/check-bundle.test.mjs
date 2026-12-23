import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { bundleProblems } from './check-bundle.mjs';

test('a build with a pattern that older Macs cannot read is refused', () => {
  const folder = mkdtempSync(join(tmpdir(), 'orchevia-bundle-'));
  try {
    assert.match(bundleProblems(folder)[0], /No script/);
    mkdirSync(join(folder, 'assets'));
    const script = join(folder, 'assets', 'index.js');
    writeFileSync(script, 'const a = /(?:^|x)(?<name>y)(?=z)(?!w)/;');
    writeFileSync(join(folder, 'index.html'), '(?<=x)');
    assert.deepEqual(bundleProblems(folder), []);
    writeFileSync(script, 'a.replace(/(?<=.)\\/+$/, ""); b.test(/(?<!c)d/)');
    const problems = bundleProblems(folder);
    assert.equal(problems.length, 2);
    assert.match(problems[0], /index\.js: …a\.replace/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
