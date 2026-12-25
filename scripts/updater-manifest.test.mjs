import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  UPDATE_BUNDLES,
  WINDOWS_UPDATE_BUNDLES,
  buildManifest,
  parsePublicKey,
  signedVersion,
  verifySignature,
} from './updater-manifest.mjs';

// Made with `tauri signer generate` and `tauri signer sign --app-version 0.1.24`
// from a throwaway key whose private half was discarded. `unversioned.sig` is of
// the same file and key, without the version.
const fixture = (name) => readFileSync(join('scripts/fixtures/updater', name));
const publicKey = fixture('throwaway.key.pub').toString().trim();
const bundle = fixture('bundle.bin');
const signature = fixture('bundle.bin.sig').toString().trim();

test('accepts a real Tauri signature and rejects any change to it', () => {
  assert.equal(parsePublicKey(publicKey).keyId.length, 8);
  assert.equal(verifySignature(bundle, signature, publicKey), true);
  assert.equal(verifySignature(Buffer.from('tampered'), signature, publicKey), false);
  // The trusted comment (timestamp and file name) is signed too.
  const text = Buffer.from(signature, 'base64').toString();
  const edited = Buffer.from(text.replace('file:bundle.bin', 'file:other.bin')).toString(
    'base64',
  );
  assert.equal(verifySignature(bundle, edited, publicKey), false);
  assert.throws(() => verifySignature(bundle, signature, ''), /empty/);
});

function releaseDir(files) {
  const dir = mkdtempSync(join(tmpdir(), 'orchevia-updater-'));
  for (const [name, content] of Object.entries(files))
    writeFileSync(join(dir, name), content);
  return dir;
}

const signedRelease = () =>
  Object.fromEntries(
    Object.values(UPDATE_BUNDLES).flatMap((asset) => [
      [asset, bundle],
      [`${asset}.sig`, signature],
    ]),
  );

test('writes one entry per platform pointing at the tagged release', () => {
  const dir = releaseDir(signedRelease());
  try {
    const manifest = buildManifest({
      dir,
      tag: 'v0.1.24',
      publicKey,
      date: new Date('2026-10-30T12:00:00.123Z'),
    });
    assert.equal(manifest.version, '0.1.24');
    assert.equal(manifest.pub_date, '2026-10-30T12:00:00Z');
    assert.deepEqual(Object.keys(manifest.platforms).sort(), [
      'darwin-aarch64',
      'darwin-x86_64',
      'linux-x86_64-appimage',
    ]);
    // Debian installs must never match: apt owns their files.
    assert.equal(manifest.platforms['linux-x86_64'], undefined);
    assert.equal(
      manifest.platforms['darwin-aarch64'].url,
      'https://github.com/iazaran/orchevia/releases/download/v0.1.24/Orchevia-macos-arm64.app.tar.gz',
    );
    assert.equal(manifest.platforms['darwin-aarch64'].signature, signature);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a release without the signing secret ships installers only', () => {
  const dir = releaseDir({ 'Orchevia-linux-x86_64.AppImage': bundle });
  try {
    assert.equal(
      buildManifest({ dir, tag: 'v0.1.24', publicKey, date: new Date() }),
      null,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('refuses partial, unverifiable or keyless signed releases', () => {
  const files = signedRelease();
  delete files['Orchevia-macos-x86_64.app.tar.gz.sig'];
  let dir = releaseDir(files);
  try {
    assert.throws(
      () => buildManifest({ dir, tag: 'v0.1.24', publicKey, date: new Date() }),
      /missing for: Orchevia-macos-x86_64\.app\.tar\.gz/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  dir = releaseDir({ ...signedRelease(), 'Orchevia-macos-arm64.app.tar.gz': 'other' });
  try {
    assert.throws(
      () => buildManifest({ dir, tag: 'v0.1.24', publicKey, date: new Date() }),
      /does not verify/,
    );
    assert.throws(
      () => buildManifest({ dir, tag: 'v0.1.24', publicKey: '', date: new Date() }),
      /no updater public key/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an update is only listed under the version it was signed for', () => {
  assert.equal(signedVersion(signature), '0.1.24');
  const unversioned = fixture('unversioned.sig').toString().trim();
  assert.equal(verifySignature(bundle, unversioned, publicKey), true);
  assert.equal(signedVersion(unversioned), undefined);
  const dir = releaseDir(signedRelease());
  const build = (tag) => buildManifest({ dir, tag, publicKey, date: new Date() });
  try {
    assert.equal(build('v0.1.24').version, '0.1.24');
    // An old file under a new number: the app would refuse it as well.
    assert.throws(() => build('v0.1.25'), /made for 0\.1\.24, not for 0\.1\.25/);
    writeFileSync(join(dir, 'Orchevia-macos-arm64.app.tar.gz.sig'), unversioned);
    assert.throws(() => build('v0.1.24'), /made for no version/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Windows has its own list, which the others never wait for', () => {
  const [asset] = Object.values(WINDOWS_UPDATE_BUNDLES);
  assert.equal(asset, 'Orchevia-windows-x86_64-setup.exe');
  const dir = releaseDir({ [asset]: bundle });
  const windows = () =>
    buildManifest({
      dir,
      tag: 'v0.1.24',
      publicKey,
      date: new Date('2026-12-24T12:00:00Z'),
      bundles: WINDOWS_UPDATE_BUNDLES,
    });
  try {
    assert.equal(windows(), null, 'an installer without a signature is only a download');
    writeFileSync(join(dir, `${asset}.sig`), signature);
    assert.deepEqual(windows().platforms, {
      'windows-x86_64': {
        signature,
        url: `https://github.com/iazaran/orchevia/releases/download/v0.1.24/${asset}`,
      },
    });
    writeFileSync(join(dir, asset), 'other');
    assert.throws(windows, /does not verify/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // Files of the other systems do not count as Windows files, nor the reverse.
  assert.equal(
    Object.keys(UPDATE_BUNDLES).some((key) => key.startsWith('windows')),
    false,
  );
  const config = JSON.parse(readFileSync('src-tauri/tauri.windows.conf.json', 'utf8'));
  assert.deepEqual(config.plugins.updater.endpoints, [
    'https://github.com/iazaran/orchevia/releases/latest/download/latest-windows.json',
  ]);
  assert.equal(config.plugins.updater.windows.installMode, 'passive');
  // The key and the rules stay the ones of every system.
  assert.deepEqual(Object.keys(config.plugins.updater).sort(), ['endpoints', 'windows']);
});

test('the command line writes the list that was asked for, with the key of the app', () => {
  const asset = 'Orchevia-windows-x86_64-setup.exe';
  const dir = releaseDir({ [asset]: bundle });
  const run = (...args) =>
    spawnSync(
      process.execPath,
      ['scripts/updater-manifest.mjs', dir, 'v0.1.24', ...args],
      {
        encoding: 'utf8',
      },
    );
  try {
    assert.match(run('windows').stdout, /installs from its downloads only/);
    // Signed by another key than the one in the app.
    writeFileSync(join(dir, `${asset}.sig`), signature);
    const other = run('windows');
    assert.notEqual(other.status, 0);
    assert.match(other.stderr, /does not verify with the app's update public key/);
    assert.throws(() => readFileSync(join(dir, 'latest-windows.json')));
    // The same folder has nothing for the other systems.
    assert.equal(run().status, 0);
    assert.notEqual(run('linux').status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the command line writes latest.json only for signed releases', () => {
  const dir = releaseDir({ 'Orchevia-linux-x86_64.deb': 'deb' });
  try {
    const run = spawnSync(
      process.execPath,
      ['scripts/updater-manifest.mjs', dir, 'v0.1.24'],
      { encoding: 'utf8' },
    );
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /installs from its downloads only/);
    assert.throws(() => readFileSync(join(dir, 'latest.json')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the app pins a minisign public key for its updates', () => {
  const config = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'));
  // Emptying it would quietly turn in-place updates off for every copy.
  assert.equal(parsePublicKey(config.plugins.updater.pubkey).keyId.length, 8);
  assert.deepEqual(config.plugins.updater.endpoints, [
    'https://github.com/iazaran/orchevia/releases/latest/download/latest.json',
  ]);
  assert.equal(config.plugins.updater.requireSignedVersion, true);
});
