import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
function fixture(run) {
  const dir = mkdtempSync(join(tmpdir(), 'orchevia-version-'));
  try {
    for (const path of ['scripts', 'src-tauri', 'crates/core', 'src/lib'])
      mkdirSync(join(dir, path), { recursive: true });
    for (const path of [
      'scripts/check-version.mjs',
      'package.json',
      'src-tauri/tauri.conf.json',
      'src-tauri/Cargo.toml',
      'crates/core/Cargo.toml',
      'Cargo.lock',
      'pnpm-lock.yaml',
      'CHANGELOG.md',
      'README.md',
      'src/lib/whats-new.ts',
    ])
      cpSync(path, join(dir, path));
    run(dir, (tag) =>
      spawnSync(
        process.execPath,
        [join(dir, 'scripts/check-version.mjs'), ...(tag ? [tag] : [])],
        { encoding: 'utf8' },
      ),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('only a dated release accepts its matching tag', () => {
  fixture((dir, check) => {
    const changelog = join(dir, 'CHANGELOG.md');
    const prefix = `## [${version}] - `;
    writeFileSync(changelog, prefix + 'Unreleased\n');
    assert.equal(check().status, 0);
    assert.match(check(`v${version}`).stderr, /before publishing/);
    writeFileSync(changelog, prefix + '2026-01-01\n');
    assert.equal(check(`v${version}`).status, 0);
    assert.notEqual(check('v99.0.0').status, 0);
    writeFileSync(changelog, prefix + 'unknown\n');
    assert.notEqual(check().status, 0);
  });
});

test('version drift in an application manifest is rejected', () => {
  fixture((dir, check) => {
    const path = join(dir, 'src-tauri/tauri.conf.json');
    const config = JSON.parse(readFileSync(path, 'utf8'));
    config.version = '99.0.0';
    writeFileSync(path, JSON.stringify(config));
    assert.notEqual(check().status, 0);
  });
});

test('the highlights name the minor version, also for a patch', () => {
  const minor = version.replace(/\.\d+$/, '');
  for (const [file, names] of [
    ['README.md', (it) => `**Version ${it}**`],
    ['src/lib/whats-new.ts', (it) => `version: '${it}'`],
  ]) {
    fixture((dir, check) => {
      const path = join(dir, file);
      const text = readFileSync(path, 'utf8');
      assert.ok(text.includes(names(minor)), file);
      assert.equal(check().status, 0);
      for (const wrong of ['0.3', version]) {
        writeFileSync(path, text.replace(names(minor), names(wrong)));
        assert.match(check().stderr, /must name the minor version/);
      }
    });
  }
});

test('version drift in either workspace lockfile package is rejected', () => {
  for (const name of ['orchevia', 'orchevia-core']) {
    fixture((dir, check) => {
      const path = join(dir, 'Cargo.lock');
      writeFileSync(
        path,
        readFileSync(path, 'utf8').replace(
          `name = "${name}"\nversion = "${version}"`,
          `name = "${name}"\nversion = "99.0.0"`,
        ),
      );
      assert.notEqual(check().status, 0, `${name} must match the manifests`);
    });
  }
});

test('Tauri npm packages and their Rust crates must share major.minor', () => {
  const lock = readFileSync('pnpm-lock.yaml', 'utf8');
  const locked = (name) =>
    new RegExp(`^  '${name}@(\\d+\\.\\d+\\.\\d+)':`, 'm').exec(lock)?.[1];
  for (const name of ['@tauri-apps/api', '@tauri-apps/plugin-dialog']) {
    const current = locked(name);
    assert.ok(current, `${name} is locked`);
    const [major, minor, patch] = current.split('.').map(Number);
    for (const [next, accepted] of [
      [`${major}.${minor}.${patch + 1}`, true],
      [`${major}.${minor + 1}.0`, false],
    ])
      fixture((dir, check) => {
        const path = join(dir, 'pnpm-lock.yaml');
        writeFileSync(
          path,
          readFileSync(path, 'utf8').replaceAll(`${name}@${current}`, `${name}@${next}`),
        );
        assert.equal(check().status === 0, accepted, `${name} ${next}`);
      });
  }
});
