import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  readdirSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// Execute the workflow's real shell block so these checks exercise its behavior.
function runBlock(path, step) {
  const lines = readFileSync(path, 'utf8').split('\n');
  const start = lines.findIndex((line) => line.trim() === `- name: ${step}`);
  assert.notEqual(start, -1, `Missing workflow step: ${step}`);
  const run = lines.findIndex(
    (line, index) => index > start && line === '        run: |',
  );
  assert.notEqual(run, -1, `Missing shell block: ${step}`);
  const body = [];
  for (const line of lines.slice(run + 1)) {
    if (line !== '' && !line.startsWith('          ')) break;
    body.push(line.slice(10));
  }
  return body.join('\n');
}
const execute = (script, options = {}) =>
  spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script], {
    encoding: 'utf8',
    ...options,
  });

test('Pages refreshes package indexes before installing apt-utils in both jobs', () => {
  const pages = '.github/workflows/pages.yml';
  for (const step of [
    'Install APT tools for validation',
    'Install APT tools for deployment',
  ]) {
    const setup = runBlock(pages, step);
    const missing = execute(`
      command() { return 1; }
      sudo() {
        case "$*" in
          'apt-get '*" update") echo update; refreshed=yes ;;
          'apt-get '*" install -y --no-install-recommends apt-utils")
            [[ "$refreshed" == yes ]] || return 100
            echo install ;;
          *) return 2 ;;
        esac
      }
      ${setup}
    `);
    assert.equal(missing.status, 0, step);
    assert.equal(missing.stdout, 'update\ninstall\n', step);
    const installed = execute(`
      command() { return 0; }
      sudo() { return 100; }
      ${setup}
    `);
    assert.equal(installed.status, 0, step);
  }
});

const result = runBlock(
  '.github/workflows/ci.yml',
  'Require every applicable check to pass',
);
const passing = {
  REUSED: 'false',
  MAIN_PUSH: 'false',
  CHANGES_RESULT: 'success',
  FRONTEND_RESULT: 'success',
  RUST_RESULT: 'success',
  DESKTOP_RESULT: 'success',
  MACOS_RESULT: 'success',
  RUST_CHANGED: 'true',
  DESKTOP_CHANGED: 'true',
  MACOS_CHANGED: 'true',
};

test('required result accepts intentional skips and rejects failures, cancellations, and missing gates', () => {
  assert.equal(execute(result, { env: passing }).status, 0);
  assert.equal(
    execute(result, {
      env: {
        ...passing,
        RUST_CHANGED: 'false',
        DESKTOP_CHANGED: 'false',
        MACOS_CHANGED: 'false',
        RUST_RESULT: 'skipped',
        DESKTOP_RESULT: 'skipped',
        MACOS_RESULT: 'skipped',
      },
    }).status,
    0,
  );
  for (const key of [
    'CHANGES_RESULT',
    'FRONTEND_RESULT',
    'RUST_RESULT',
    'DESKTOP_RESULT',
    'MACOS_RESULT',
  ]) {
    for (const value of ['failure', 'cancelled', 'skipped'])
      assert.notEqual(
        execute(result, { env: { ...passing, [key]: value } }).status,
        0,
        `${key}=${value}`,
      );
  }
  assert.notEqual(
    execute(result, { env: { ...passing, RUST_CHANGED: '', RUST_RESULT: 'skipped' } })
      .status,
    0,
  );
  assert.notEqual(
    execute(result, { env: { ...passing, MACOS_CHANGED: '', MACOS_RESULT: 'skipped' } })
      .status,
    0,
  );
});

const assets = [
  'Orchevia-linux-x86_64.deb',
  'Orchevia-linux-x86_64.AppImage',
  'Orchevia-macos-arm64.dmg',
  'Orchevia-macos-x86_64.dmg',
];
const checksums = runBlock('.github/workflows/release.yml', 'Checksums');

test('publication requires all four nonempty installers and produces their exact checksums', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orchevia-publish-'));
  const artifactDir = join(dir, 'release-artifacts');
  mkdirSync(artifactDir);
  try {
    for (const name of assets.slice(0, 3)) writeFileSync(join(artifactDir, name), name);
    assert.notEqual(
      execute(checksums, { cwd: dir }).status,
      0,
      'a missing Intel DMG must block publication',
    );
    writeFileSync(join(artifactDir, assets[3]), '');
    assert.notEqual(
      execute(checksums, { cwd: dir }).status,
      0,
      'an empty DMG must block publication',
    );
    writeFileSync(join(artifactDir, assets[3]), assets[3]);
    assert.equal(execute(checksums, { cwd: dir }).status, 0);
    const sums = readFileSync(join(artifactDir, 'SHA256SUMS'), 'utf8');
    for (const name of assets)
      assert.ok(
        sums.includes(`${createHash('sha256').update(name).digest('hex')}  ./${name}`),
      );
    rmSync(join(artifactDir, 'SHA256SUMS'));
    writeFileSync(join(artifactDir, 'unexpected.rpm'), 'extra');
    assert.notEqual(
      execute(checksums, { cwd: dir }).status,
      0,
      'unexpected release contents must be rejected',
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('signed update files publish only as a complete set', () => {
  const updates = [
    'Orchevia-linux-x86_64.AppImage.sig',
    'Orchevia-macos-arm64.app.tar.gz',
    'Orchevia-macos-arm64.app.tar.gz.sig',
    'Orchevia-macos-x86_64.app.tar.gz',
    'Orchevia-macos-x86_64.app.tar.gz.sig',
  ];
  const dir = mkdtempSync(join(tmpdir(), 'orchevia-publish-'));
  const artifactDir = join(dir, 'release-artifacts');
  mkdirSync(artifactDir);
  try {
    for (const name of assets) writeFileSync(join(artifactDir, name), name);
    for (const name of updates.slice(0, 4)) writeFileSync(join(artifactDir, name), name);
    assert.notEqual(
      execute(checksums, { cwd: dir }).status,
      0,
      'a missing update signature must block publication',
    );
    writeFileSync(join(artifactDir, updates[4]), updates[4]);
    assert.equal(execute(checksums, { cwd: dir }).status, 0);
    const sums = readFileSync(join(artifactDir, 'SHA256SUMS'), 'utf8');
    assert.match(sums, /\.\/Orchevia-macos-arm64\.app\.tar\.gz\n/);
    assert.doesNotMatch(sums, /\.sig/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('signing without the public key of the app stops before building', () => {
  const build = runBlock(
    '.github/workflows/release.yml',
    'Build and package (capture bundler stdout and stderr)',
  );
  const dir = mkdtempSync(join(tmpdir(), 'orchevia-build-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  mkdirSync(join(dir, 'src-tauri'));
  // A stand-in pnpm records the arguments the real build would get.
  writeFileSync(join(bin, 'pnpm'), '#!/bin/sh\nprintf "%s\\n" "$@" > args\n', {
    mode: 0o755,
  });
  const run = (pubkey, key) => {
    writeFileSync(
      join(dir, 'src-tauri/tauri.conf.json'),
      JSON.stringify({ plugins: { updater: { pubkey } } }),
    );
    rmSync(join(dir, 'args'), { force: true });
    return execute(build, {
      cwd: dir,
      env: {
        PATH: `${bin}:${String(process.env.PATH)}`,
        RELEASE_BUNDLES: 'deb,appimage',
        RELEASE_TARGET: '',
        RUNNER_OS: 'Linux',
        TAURI_SIGNING_PRIVATE_KEY: key,
      },
    });
  };
  try {
    let result = run('', 'secret');
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, /no plugins\.updater\.pubkey/);
    assert.equal(run('', '').status, 0);
    assert.doesNotMatch(
      readFileSync(join(dir, 'args'), 'utf8'),
      /createUpdaterArtifacts/,
    );
    result = run('cHVibGlj', 'secret');
    assert.equal(result.status, 0, result.stderr);
    assert.match(readFileSync(join(dir, 'args'), 'utf8'), /createUpdaterArtifacts":true/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const stage = runBlock('.github/workflows/release.yml', 'Stage artifacts');

function stagingFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'orchevia-stage-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const lipo = (archs) =>
    writeFileSync(join(bin, 'lipo'), `#!/bin/sh\necho '${archs}'\n`, { mode: 0o755 });
  return { dir, lipo, path: `${bin}:${String(process.env.PATH)}` };
}

test('macOS staging names the DMG by its target architecture and rejects any other binary', () => {
  const { dir, lipo, path } = stagingFixture();
  try {
    const bundle = join(dir, 'target/x86_64-apple-darwin/release/bundle');
    const executables = join(bundle, 'macos/Orchevia.app/Contents/MacOS');
    mkdirSync(executables, { recursive: true });
    writeFileSync(join(executables, 'orchevia'), 'binary', { mode: 0o755 });
    mkdirSync(join(bundle, 'dmg'));
    writeFileSync(join(bundle, 'dmg/Orchevia_0.1.17_x64.dmg'), 'intel dmg');
    const env = {
      PATH: path,
      RUNNER_OS: 'macOS',
      RELEASE_ARCH: 'x86_64',
      RELEASE_TARGET: 'x86_64-apple-darwin',
    };
    for (const archs of ['arm64', 'x86_64 arm64']) {
      lipo(archs);
      assert.notEqual(
        execute(stage, { cwd: dir, env }).status,
        0,
        `a ${archs} binary must not ship as the Intel DMG`,
      );
    }
    lipo('x86_64');
    assert.equal(execute(stage, { cwd: dir, env }).status, 0);
    assert.equal(
      readFileSync(join(dir, 'release-artifacts/Orchevia-macos-x86_64.dmg'), 'utf8'),
      'intel dmg',
    );
    // A signed update bundle ships beside the DMG, and never without its signature.
    writeFileSync(join(bundle, 'macos/Orchevia.app.tar.gz'), 'update');
    assert.notEqual(execute(stage, { cwd: dir, env }).status, 0);
    writeFileSync(join(bundle, 'macos/Orchevia.app.tar.gz.sig'), 'signature');
    assert.equal(execute(stage, { cwd: dir, env }).status, 0);
    for (const [name, content] of [
      ['Orchevia-macos-x86_64.app.tar.gz', 'update'],
      ['Orchevia-macos-x86_64.app.tar.gz.sig', 'signature'],
    ])
      assert.equal(readFileSync(join(dir, 'release-artifacts', name), 'utf8'), content);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Linux staging requires both packages from the host bundle', () => {
  const { dir, path } = stagingFixture();
  try {
    const bundle = join(dir, 'target/release/bundle');
    mkdirSync(join(bundle, 'deb'), { recursive: true });
    mkdirSync(join(bundle, 'appimage'), { recursive: true });
    writeFileSync(join(bundle, 'deb/orchevia_0.1.17_amd64.deb'), 'deb');
    const env = {
      PATH: path,
      RUNNER_OS: 'Linux',
      RELEASE_ARCH: 'x86_64',
      RELEASE_TARGET: '',
    };
    // Tauri 2.13 keeps the bundler's own linuxdeploy AppImages beside the
    // package; v0.5.1 first staged one of them instead of the app.
    mkdirSync(join(bundle, 'appimage/tools'));
    writeFileSync(join(bundle, 'appimage/tools/linuxdeploy-x86_64.AppImage'), 'tool');
    assert.notEqual(
      execute(stage, { cwd: dir, env }).status,
      0,
      'a missing AppImage must block staging',
    );
    writeFileSync(join(bundle, 'appimage/orchevia_0.1.17_amd64.AppImage'), 'appimage');
    writeFileSync(join(bundle, 'appimage/orchevia_0.1.17_amd64.AppImage.sig'), 'sig');
    writeFileSync(join(bundle, 'deb/orchevia_0.1.17_amd64.deb.sig'), 'deb sig');
    assert.equal(execute(stage, { cwd: dir, env }).status, 0);
    assert.equal(
      readFileSync(
        join(dir, 'release-artifacts/Orchevia-linux-x86_64.AppImage.sig'),
        'utf8',
      ),
      'sig',
    );
    for (const [name, content] of [
      ['Orchevia-linux-x86_64.deb', 'deb'],
      ['Orchevia-linux-x86_64.AppImage', 'appimage'],
    ])
      assert.equal(readFileSync(join(dir, 'release-artifacts', name), 'utf8'), content);
    // Two packages of a kind leave no way to tell which one ships.
    writeFileSync(join(bundle, 'appimage/other_0.1.17_amd64.AppImage'), 'other');
    assert.notEqual(execute(stage, { cwd: dir, env }).status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function releaseMatrix() {
  const lines = readFileSync('.github/workflows/release.yml', 'utf8').split('\n');
  const start = lines.findIndex((line) => line.trim() === 'include:');
  const entries = [];
  for (const line of lines.slice(start + 1)) {
    const item = /^ {10}- (\w+): (.*)$/.exec(line);
    const field = /^ {12}(\w+): (.*)$/.exec(line);
    if (item) entries.push({ [item[1]]: item[2] });
    else if (field && entries.length) entries[entries.length - 1][field[1]] = field[2];
    else if (line.trim() && !line.trim().startsWith('#')) break;
  }
  return entries;
}

test('macOS release builds keep the .app that staging inspects, for the right targets', () => {
  const mac = releaseMatrix().filter((entry) => entry.os?.startsWith('macos'));
  assert.deepEqual(
    mac.map(({ arch, target }) => [arch, target]),
    [
      ['arm64', 'aarch64-apple-darwin'],
      ['x86_64', 'x86_64-apple-darwin'],
    ],
  );
  // Requesting `dmg` alone makes Tauri delete the .app after packaging.
  for (const entry of mac)
    assert.deepEqual(entry.bundles.split(',').sort(), ['app', 'dmg']);
});

test('macOS packaging retries only a busy DMG creation and reuses the compiled app', () => {
  const script = fileURLToPath(new URL('./package-macos.sh', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'orchevia-macos-package-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'pnpm'),
    `#!/bin/bash
printf '%s\t' "$@" >> calls
printf '\n' >> calls
if [[ "$2" == build ]]; then
  if [[ "$SCENARIO" == compile-error ]]; then exit 17; fi
  echo compiled
elif [[ "$SCENARIO" == other-error ]]; then
  echo 'hdiutil: attach failed - Resource busy' >&2
  exit 23
elif [[ "$SCENARIO" == repeat-busy || ( "$SCENARIO" == busy && ! -f attempted ) ]]; then
  touch attempted
  echo 'hdiutil: create failed - Resource busy' >&2
  exit 31
else
  echo packaged
fi
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(bin, 'sleep'),
    '#!/bin/bash\nprintf "sleep\\t%s\\n" "$1" >> calls\n',
    {
      mode: 0o755,
    },
  );
  const target = 'x86_64-apple-darwin';
  const config = '{"bundle": {"createUpdaterArtifacts": true}}';
  const options = ['--ci', '--verbose', '--target', target, '--config', config];
  const build = ['tauri', 'build', ...options, '--no-bundle', '--', '--locked'];
  const bundle = ['tauri', 'bundle', ...options, '--bundles', 'app,dmg'];
  const retry = ['sleep', '10'];
  const cases = [
    { scenario: 'success', status: 0, calls: [build, bundle] },
    { scenario: 'compile-error', status: 17, calls: [build] },
    { scenario: 'other-error', status: 23, calls: [build, bundle] },
    { scenario: 'busy', status: 0, calls: [build, bundle, retry, bundle] },
    { scenario: 'repeat-busy', status: 31, calls: [build, bundle, retry, bundle] },
  ];
  try {
    for (const { scenario, status, calls } of cases) {
      const cwd = join(dir, scenario);
      mkdirSync(cwd);
      const result = spawnSync('bash', [script, target, 'app,dmg', '--config', config], {
        cwd,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${bin}:${String(process.env.PATH)}`,
          SCENARIO: scenario,
        },
      });
      assert.equal(result.status, status, result.stderr || scenario);
      const actual = readFileSync(join(cwd, 'calls'), 'utf8')
        .trimEnd()
        .split('\n')
        .map((line) => line.trimEnd().split('\t'));
      assert.deepEqual(actual, calls, scenario);
      if (scenario === 'busy') {
        const log = readFileSync(join(cwd, 'build.log'), 'utf8');
        assert.match(
          log,
          /compiled[\s\S]+hdiutil: create failed - Resource busy[\s\S]+packaged/,
        );
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('macOS apps are signed as a whole and checked before they ship', () => {
  // The linker's signature alone makes a downloaded app "damaged" (v0.1.20).
  const config = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'));
  assert.equal(config.bundle.macOS.signingIdentity, '-');
  const release = readFileSync('.github/workflows/release.yml', 'utf8');
  const verify = release.indexOf('- name: Verify the macOS app');
  assert.ok(verify > release.indexOf('- name: Build and package'));
  assert.ok(verify < release.indexOf('- name: Stage artifacts'));
  assert.match(
    release.slice(release.indexOf('- name: Build and package'), verify),
    /if \[ "\$RUNNER_OS" = macOS \]; then\n\s+bash scripts\/package-macos\.sh "\$RELEASE_TARGET" "\$RELEASE_BUNDLES" "\$\{updater\[@\]\}"/,
  );
  assert.match(
    release.slice(verify, release.indexOf('- name: Stage artifacts')),
    /if: runner\.os == 'macOS'\n[\s\S]*\n\s+run: bash scripts\/verify-macos-app\.sh "target\/\$RELEASE_TARGET\/release\/bundle" --launch\n/,
  );
  // Child programs may ask to control other apps, and nothing else is opened.
  assert.equal(config.bundle.macOS.entitlements, './Entitlements.plist');
  assert.deepEqual(
    readFileSync('src-tauri/Entitlements.plist', 'utf8').match(/<key>.*<\/key>/g),
    ['<key>com.apple.security.automation.apple-events</key>'],
  );
  // The notes give steps that still work on macOS 15 and later.
  assert.match(release, /\*\*Open Anyway\*\*/);
  assert.doesNotMatch(release, /right-click/i);
  // Pull requests that touch packaging run the same checks on Apple Silicon.
  assert.match(
    readFileSync('.github/workflows/ci.yml', 'utf8'),
    /if: needs\.changes\.outputs\.macos == 'true'\n\s+runs-on: macos-15\n[\s\S]*?run: bash scripts\/package-macos\.sh aarch64-apple-darwin app,dmg\n\s+- run: bash scripts\/verify-macos-app\.sh target\/aarch64-apple-darwin\/release\/bundle --use "\$RUNNER_TEMP\/orchevia-walk"\n/,
  );
});

test('Linux release packages keep the Ubuntu 24.04 build baseline', () => {
  assert.match(
    readFileSync('.github/workflows/release.yml', 'utf8'),
    /- os: ubuntu-24\.04\n\s+arch: x86_64\n\s+target: ''\n\s+bundles: deb,appimage\n/,
  );
});

test('Linux packages are launched before they ship', () => {
  const release = readFileSync('.github/workflows/release.yml', 'utf8');
  const verify = release.indexOf('- name: Verify the Linux packages launch');
  const stageAt = release.indexOf('- name: Stage artifacts');
  assert.ok(verify > release.indexOf('- name: Build and package'));
  assert.ok(verify < stageAt);
  assert.match(
    release.slice(verify, stageAt),
    /if: runner\.os == 'Linux'\n[\s\S]*\n\s+bash scripts\/verify-linux-app\.sh target\/release\/bundle\n/,
  );
  // The launch expects the data folder of the identifier users already have.
  const config = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'));
  assert.ok(
    readFileSync('scripts/verify-linux-app.sh', 'utf8')
      .split('\n')
      .includes(`identifier=${String(config.identifier)}`),
  );
});

test('Linux packages are installed on clean systems before they ship', () => {
  const release = readFileSync('.github/workflows/release.yml', 'utf8');
  const check =
    'run: bash scripts/verify-linux-install.sh target/release/bundle latest\n';
  const at = release.indexOf(check);
  assert.ok(at > release.indexOf('- name: Verify the Linux packages launch'));
  assert.ok(at < release.indexOf('- name: Stage artifacts'));

  const linux = readFileSync('.github/workflows/linux.yml', 'utf8');
  assert.ok(linux.endsWith(check));
  assert.match(linux, /\npermissions:\n {2}contents: read\n/);
  assert.doesNotMatch(linux, /secrets\.|write|\n {2}push:/);
  // The same system and packages as a release.
  assert.match(linux, /runs-on: ubuntu-24\.04\n/);
  assert.match(linux, /pnpm tauri build --ci --bundles deb,appimage -- --locked\n/);
  // Everything that the check runs in the containers starts this workflow.
  const script = readFileSync('scripts/verify-linux-install.sh', 'utf8');
  const [, copied = ''] = /\ncp ("\$here\/.*) "\$work\/check\/"\n/.exec(script) ?? [];
  const scripts = copied.match(/[\w-]+\.sh/g) ?? [];
  assert.equal(scripts.length, 3);
  for (const name of scripts) assert.ok(linux.includes(`- 'scripts/${name}'\n`), name);
});

// Test functions of a top-level module, as libtest names them.
function testsIn(file, module) {
  const source = readFileSync(`crates/core/src/${file}.rs`, 'utf8');
  const start = source.indexOf(`\nmod ${module} {`);
  if (start === -1) return [];
  const end = source.indexOf('\nmod ', start + 1);
  return Array.from(
    source
      .slice(start, end === -1 ? undefined : end)
      .matchAll(/#\[(?:tokio::)?test\]\s*(?:#\[[^\]]*\]\s*)*(?:async )?fn (\w+)/g),
    (match) => match[1],
  );
}

test('macOS CI runs the process-tree cleanup tests, and every filter selects tests', () => {
  const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
  const job = ci.slice(ci.indexOf('\n  macos:'), ci.indexOf('\n  result:'));
  assert.match(
    job,
    /if: needs\.changes\.outputs\.macos == 'true'\n\s+runs-on: macos-15\n/,
  );
  const step = /- name: Process-tree cleanup tests\n\s+run: >-\n((?: {10}.*\n)+)/.exec(
    job,
  );
  assert.ok(step, 'missing cleanup test step');
  const command = step[1].trim().split(/\s+/);
  const separator = command.indexOf('--');
  assert.deepEqual(command.slice(0, separator), [
    'cargo',
    'test',
    '-p',
    'orchevia-core',
    '--locked',
    '--lib',
  ]);
  // libtest runs every test whose path contains one of the filters.
  const selected = command.slice(separator + 1).flatMap((filter) => {
    const [file = '', module = '', name = ''] = filter.split('::');
    const tests = testsIn(file, module).filter((test) => test.startsWith(name));
    assert.ok(tests.length > 0, `${filter} selects no test`);
    return tests;
  });
  for (const name of [
    'timeout_stops_descendants_in_the_process_group',
    'app_exit_cleanup_stops_tracked_groups',
    'a_finished_exchange_stops_everything_the_server_started',
    'timeout_returns_promptly_while_a_grandchild_holds_the_pipe',
    'noisy_login_shell_reports_path_promptly_and_its_jobs_are_stopped',
    'cancel_and_timeout_stop_descendants_and_keep_partial_output',
  ])
    assert.ok(selected.includes(name), name);
  // Every part of the signing rehearsal names a test that exists.
  const [, pattern = ''] =
    /--test-name-pattern '([^']+)' scripts\/workflows\.test\.mjs\n/.exec(job) ?? [];
  const names = Array.from(
    readFileSync('scripts/workflows.test.mjs', 'utf8').matchAll(/^test\('(.+)', /gm),
    ([, name = '']) => name,
  );
  for (const part of pattern.split('|'))
    assert.ok(part !== '' && names.some((name) => name.includes(part)), part);
  // A cleanup failure stops the job before the long packaging step.
  assert.ok(
    job.indexOf('Process-tree cleanup tests') < job.indexOf('scripts/package-macos.sh'),
  );
});

test('the weekly CLI canary checks the newest CLIs without secrets or saved caches', () => {
  const canary = readFileSync('.github/workflows/cli-canary.yml', 'utf8');
  assert.match(
    canary,
    /\n {2}schedule:\n {4}- cron: '\d+ \d+ \* \* [0-6]'\n {2}workflow_dispatch:\n/,
  );
  assert.match(canary, /\npermissions:\n {2}contents: read\n/);
  assert.doesNotMatch(canary, /secrets\.|macos-|windows-/);
  assert.match(canary, /runs-on: ubuntu-latest\n/);
  assert.match(canary, /save-if: false\n/);
  assert.match(canary, /@anthropic-ai\/claude-code@latest @openai\/codex@latest/);
  assert.match(
    canary,
    /run: cargo test -p orchevia-core --locked --lib cli_canary -- --ignored --nocapture\n/,
  );
  // The filter reaches the ignored live checks, one per CLI and variable.
  assert.match(
    readFileSync('crates/core/src/lib.rs', 'utf8'),
    /#\[cfg\(test\)\]\nmod cli_canary;/,
  );
  const source = readFileSync('crates/core/src/cli_canary.rs', 'utf8');
  for (const [cli, variable] of [
    ['Claude', 'ORCHEVIA_CANARY_CLAUDE'],
    ['Codex', 'ORCHEVIA_CANARY_CODEX'],
  ]) {
    assert.ok(canary.includes(`echo "${variable}=`), variable);
    assert.ok(
      source.includes(`check_cli(AdapterKind::${cli}, "${variable}");`),
      variable,
    );
  }
  assert.equal(source.match(/#\[ignore = /g)?.length, 2);
});

test('the release freezes notarization opt-in and publishes matching macOS instructions', () => {
  const workflow = '.github/workflows/release.yml';
  const source = readFileSync(workflow, 'utf8');
  assert.match(source, /on:\s+push:\s+tags:\s+- 'v\*\.\*\.\*'\s+permissions:/);
  assert.match(source, /Sign and notarize the macOS app and DMG\s+timeout-minutes: 45/);
  const select = runBlock(workflow, 'Select macOS signing mode');
  const notes = runBlock(workflow, 'Write release notes');
  const cwd = mkdtempSync(join(tmpdir(), 'orchevia-signing-mode-'));
  try {
    for (const value of ['', 'false', 'true', 'yes']) {
      const env = { MACOS_NOTARIZE: value, GITHUB_OUTPUT: join(cwd, 'output') };
      writeFileSync(env.GITHUB_OUTPUT, '');
      const selected = execute(select, { cwd, env });
      if (value === 'yes') {
        assert.notEqual(selected.status, 0, 'typos must not silently disable signing');
        continue;
      }
      assert.equal(selected.status, 0, selected.stderr);
      const mode = readFileSync(env.GITHUB_OUTPUT, 'utf8').trim();
      assert.equal(mode, value === 'true' ? 'notarize=true' : 'notarize=false');
      const result = execute(notes, { cwd, env: { MACOS_NOTARIZE: mode.split('=')[1] } });
      assert.equal(result.status, 0, result.stderr);
      const copy = readFileSync(join(cwd, 'release-notes.md'), 'utf8');
      if (value === 'true') {
        assert.match(copy, /notarized by Apple/);
        assert.doesNotMatch(copy, /Open Anyway|xattr/);
      } else {
        assert.match(copy, /Open Anyway/);
        assert.doesNotMatch(copy, /have been notarized/);
      }
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('both signed Mac bundles require Apple credentials, acceptance and stapling without logging secrets', () => {
  const script = fileURLToPath(new URL('./package-macos.sh', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'orchevia-mac-sign-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const tool = (name, body) =>
    writeFileSync(join(bin, name), '#!/bin/bash\nset -eu\n' + body, { mode: 0o755 });
  tool(
    'pnpm',
    `
    echo "$APPLE_CERTIFICATE $APPLE_CERTIFICATE_PASSWORD $APPLE_API_KEY $APPLE_API_ISSUER"
    cat "$APPLE_API_KEY_PATH"
    [[ "$1 $2" == "tauri bundle" && "$*" != *"--verbose"* ]]
    [[ "$(cat "$APPLE_API_KEY_PATH")" == 'FAKE-PRIVATE-KEY' ]]
    [[ "$*" == *"createUpdaterArtifacts"* ]]
    printf 'bundle %s\\n' "$*" >> calls
    [[ "$SCENARIO" != bundle-failure ]] || exit 8
    target="target/$RELEASE_TARGET/release/bundle"
    mkdir -p "$target/dmg" "$target/macos/Orchevia.app"
    echo dmg > "$target/dmg/Orchevia.dmg"
  `,
  );
  tool(
    'xcrun',
    `
    echo "$APPLE_API_ISSUER" >&2
    printf '%s %s %s\\n' "$1" "$2" "$3" >> calls
    case "$1 $2" in
      "stapler validate") [[ "$3" == *.app && "$SCENARIO" != unstapled-app ]] ;;
      "notarytool submit")
        [[ "$3" == *.dmg && -f "$3" && "$*" == *"--wait"* && "$*" == *"--output-format json"* ]]
        [[ "$*" == *"--key $APPLE_API_KEY_PATH"* && "$*" == *"--key-id $APPLE_API_KEY"* && "$*" == *"--issuer $APPLE_API_ISSUER"* ]]
        if [[ "$SCENARIO" == rejected ]]; then echo '{"status":"Invalid"}'; else echo '{"status":"Accepted"}'; fi ;;
      "stapler staple") [[ "$3" == *.dmg && "$SCENARIO" != stapler-failure ]] ;;
      *) exit 5 ;;
    esac
  `,
  );
  // A Mac reads Apple's answer with its own tool.
  if (process.platform !== 'darwin')
    tool(
      'plutil',
      `node -e 'console.log(JSON.parse(require("node:fs").readFileSync(process.argv[1])).status)' "$6"`,
    );
  const credentials = {
    APPLE_SIGNING_IDENTITY: 'Developer ID Application: Test (ABCD123456)',
    APPLE_CERTIFICATE: 'FAKE-CERTIFICATE',
    APPLE_CERTIFICATE_PASSWORD: 'FAKE-PASSWORD',
    APPLE_API_KEY: 'FAKE-KEY-ID',
    APPLE_API_ISSUER: 'FAKE-ISSUER',
    APPLE_API_PRIVATE_KEY: 'FAKE-PRIVATE-KEY',
  };
  const run = (target, scenario, override = {}) => {
    const cwd = mkdtempSync(join(dir, 'build-'));
    const temp = join(cwd, 'private');
    mkdirSync(temp);
    const result = spawnSync(
      'bash',
      [
        script,
        '--notarize-built-app',
        target,
        'app,dmg',
        '--config',
        '{"bundle":{"createUpdaterArtifacts":true}}',
      ],
      {
        cwd,
        encoding: 'utf8',
        env: {
          PATH: `${bin}:${process.env.PATH}`,
          TMPDIR: temp,
          ...credentials,
          RELEASE_TARGET: target,
          SCENARIO: scenario,
          ...override,
        },
      },
    );
    const read = (name) =>
      existsSync(join(cwd, name)) ? readFileSync(join(cwd, name), 'utf8') : '';
    assert.doesNotMatch(result.stdout + result.stderr + read('build.log'), /FAKE-/);
    assert.deepEqual(
      readdirSync(temp),
      [],
      'remove API key and private logs on success and failure',
    );
    return { ...result, calls: read('calls') };
  };
  try {
    for (const target of ['aarch64-apple-darwin', 'x86_64-apple-darwin']) {
      const signed = run(target, 'success');
      assert.equal(signed.status, 0, signed.stderr);
      assert.match(
        signed.calls,
        new RegExp(
          `bundle .*--target ${target} .*[\\s\\S]*stapler validate .*\\.app\\nnotarytool submit .*\\.dmg\\nstapler staple .*\\.dmg`,
        ),
      );
    }
    const target = 'aarch64-apple-darwin';
    for (const key of Object.keys(credentials)) {
      const missing = run(target, 'success', { [key]: '' });
      assert.notEqual(missing.status, 0, key);
      assert.equal(missing.calls, '', key);
    }
    for (const failure of [
      'bundle-failure',
      'unstapled-app',
      'rejected',
      'stapler-failure',
    ]) {
      const attempt = run(target, failure);
      assert.notEqual(attempt.status, 0, failure);
      if (failure !== 'stapler-failure')
        assert.doesNotMatch(attempt.calls, /stapler staple/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The text of one job, from its name to the next job or the end. */
function job(path, name) {
  const lines = readFileSync(path, 'utf8').split('\n');
  const start = lines.indexOf(`  ${name}:`);
  assert.notEqual(start, -1, `Missing job: ${name}`);
  const next = lines.findIndex((line, index) => index > start && /^ {2}[\w#]/.test(line));
  return lines.slice(start, next === -1 ? undefined : next).join('\n');
}

test('the Windows preview can never hold up or change a Linux or macOS release', () => {
  const release = '.github/workflows/release.yml';
  for (const name of ['settings', 'interface', 'rust', 'validate', 'build', 'publish'])
    assert.doesNotMatch(job(release, name), /windows/i, name);
  assert.match(job(release, 'publish'), /pattern: release-\*\n/);

  const build = job(release, 'windows-build');
  assert.match(build, /needs: \[settings\]\n/);
  assert.match(build, /name: windows-preview\n/);
  assert.match(build, /verify-windows-app\.ps1 target\/release\/bundle\n/);
  assert.doesNotMatch(build, /permissions:|secrets\.|name: release-/);

  const publish = job(release, 'windows-publish');
  assert.match(publish, /needs: \[publish, windows-sign, windows-update\]\n/);
  assert.match(publish, /needs\.publish\.result == 'success'/);
  assert.match(publish, /needs\.windows-update\.result == 'success'\n/);
  assert.match(publish, /permissions:\n {6}contents: write\n {4}runs-on/);
  assert.doesNotMatch(publish, /secrets\.|actions\/checkout/);
  // Only Windows has this list. The one of the others is published by then.
  assert.doesNotMatch(publish, /latest\.json/);
});

test('only the signing job of Windows can ask for an identity, and it stores no secret', () => {
  const release = '.github/workflows/release.yml';
  const sign = job(release, 'windows-sign');
  assert.match(sign, /needs: \[validate, windows-build\]\n/);
  assert.match(sign, /if: needs\.windows-build\.outputs\.sign == 'true'\n/);
  assert.match(
    sign,
    /permissions:\n {6}contents: read\n {6}id-token: write\n {4}environment: windows-signing\n/,
  );
  assert.doesNotMatch(sign, /secrets\.|contents: write|cargo|tauri build/);
  const source = readFileSync(release, 'utf8');
  assert.equal(source.match(/id-token: write/g)?.length, 1);
  // The identity is there for the signatures alone, not for the app that starts next.
  const at = (text) => {
    assert.notEqual(sign.indexOf(text), -1, text);
    return sign.indexOf(text);
  };
  assert.ok(at('pnpm install') < at('azure/login@v3'));
  assert.ok(at('package-windows.ps1') < at('az account clear'));
  assert.ok(at('az account clear') < at('verify-windows-app.ps1'));
  // The package called "sign" without a version is of somebody else.
  assert.match(sign, /dotnet tool install sign --version \d\S+ --tool-path/);
  // What ships is checked against the publisher, and before it is handed on.
  assert.match(
    sign,
    /verify-windows-app\.ps1 target\/release\/bundle -Publisher \$env:WINDOWS_SIGN_PUBLISHER\n/,
  );
  assert.ok(at('-Publisher') < at('name: windows-signed'));

  // A failed signature stops the Windows files: nothing falls back to unsigned.
  const update = job(release, 'windows-update');
  assert.match(update, /needs: \[validate, windows-build, windows-sign\]\n/);
  assert.match(update, /!cancelled\(\) && needs\.validate\.result == 'success' &&\n/);
  assert.match(
    update,
    /needs\.windows-build\.result == 'success' &&\n\s+\(needs\.windows-sign\.result == 'success' \|\| needs\.windows-build\.outputs\.sign == 'false'\)\n/,
  );
  assert.match(
    update,
    /name: \$\{\{ needs\.windows-build\.outputs\.sign == 'true' && 'windows-signed' \|\| 'windows-preview' \}\}\n/,
  );
  assert.doesNotMatch(update, /permissions:/);
});

test('Windows signing is off unless it is switched on completely', () => {
  const select = runBlock('.github/workflows/release.yml', 'Select Windows signing mode');
  const cwd = mkdtempSync(join(tmpdir(), 'orchevia-windows-mode-'));
  const common = {
    WINDOWS_SIGN: 'true',
    WINDOWS_SIGN_PUBLISHER: 'Example Ltd',
    AZURE_CLIENT_ID: 'client',
    AZURE_TENANT_ID: 'tenant',
  };
  const artifact = {
    ...common,
    WINDOWS_SIGN_ENDPOINT: 'https://weu.codesigning.azure.net',
    WINDOWS_SIGN_ACCOUNT: 'account',
    WINDOWS_SIGN_PROFILE: 'profile',
  };
  const vault = {
    ...common,
    WINDOWS_SIGN_KEY_VAULT_URL: 'https://example.vault.azure.net',
    WINDOWS_SIGN_KEY_VAULT_CERTIFICATE: 'code-signing',
  };
  const mode = (env) => {
    const output = join(cwd, 'output');
    writeFileSync(output, '');
    const result = execute(select, {
      cwd,
      env: { PATH: process.env.PATH, ...env, GITHUB_OUTPUT: output },
    });
    return { ...result, output: readFileSync(output, 'utf8') };
  };
  try {
    for (const value of ['', 'false'])
      assert.equal(mode({ ...artifact, WINDOWS_SIGN: value }).output, 'sign=false\n');
    for (const env of [artifact, vault]) {
      const on = mode(env);
      assert.equal(on.status, 0, on.stderr);
      assert.equal(on.output, 'sign=true\n');
      // GitHub gives an empty text for a variable that does not exist.
      for (const name of Object.keys(env).filter((key) => key !== 'WINDOWS_SIGN')) {
        const missing = mode({ ...env, [name]: '' });
        assert.notEqual(missing.status, 0, name);
        assert.equal(missing.output, '', name);
        assert.match(missing.stderr, /WINDOWS_SIGN is true, but the variable \w+ is/);
      }
    }
    assert.match(mode({ ...artifact, ...vault }).stderr, /not both/);
    for (const value of ['yes', 'True', '1']) {
      const typo = mode({ ...artifact, WINDOWS_SIGN: value });
      assert.notEqual(typo.status, 0, 'a typo must not quietly give an unsigned release');
      assert.match(typo.stderr, /true, false or unset/);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('the Windows installer gets a checksum that matches and an update signature with the key', () => {
  const prepare = runBlock(
    '.github/workflows/release.yml',
    'Name, sum and sign the Windows installer',
  );
  const run = (key) => {
    const cwd = mkdtempSync(join(tmpdir(), 'orchevia-windows-'));
    mkdirSync(join(cwd, 'windows-files'));
    writeFileSync(join(cwd, 'windows-files/Orchevia_1.4.0_x64-setup.exe'), 'installer');
    const result = execute(
      `pnpm() { printf '%s\\n' "$@"; echo signature > "\${!#}.sig"; }\n${prepare}\ncd windows-files; sha256sum -c *.sha256`,
      {
        cwd,
        env: {
          PATH: process.env.PATH,
          GITHUB_REF_NAME: 'v1.4.0',
          TAURI_SIGNING_PRIVATE_KEY: key,
        },
      },
    );
    const files = readdirSync(join(cwd, 'windows-files')).sort();
    rmSync(cwd, { recursive: true, force: true });
    assert.equal(result.status, 0, result.stderr);
    return { files, lines: result.stdout.trim().split('\n') };
  };
  const setup = 'Orchevia-windows-x86_64-setup.exe';
  const signed = run('key');
  assert.deepEqual(signed.lines, [
    'tauri',
    'signer',
    'sign',
    '--app-version',
    '1.4.0',
    `windows-files/${setup}`,
    `${setup}: OK`,
  ]);
  assert.deepEqual(signed.files, [setup, `${setup}.sha256`, `${setup}.sig`]);
  const unsigned = run('');
  assert.deepEqual(unsigned.files, [setup, `${setup}.sha256`]);
});

test('copies hear of a Windows update only after its files are there', () => {
  const upload = runBlock('.github/workflows/release.yml', 'Upload the Windows files');
  const setup = 'Orchevia-windows-x86_64-setup.exe';
  const run = (files) => {
    const cwd = mkdtempSync(join(tmpdir(), 'orchevia-windows-'));
    mkdirSync(join(cwd, 'windows-files'));
    for (const file of files) writeFileSync(join(cwd, 'windows-files', file), file);
    const result = execute(`gh() { echo "$*"; }\n${upload}`, {
      cwd,
      env: {
        PATH: process.env.PATH,
        GITHUB_REF_NAME: 'v1.4.0',
        GITHUB_REPOSITORY: 'o/r',
      },
    });
    rmSync(cwd, { recursive: true, force: true });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim().split('\n');
  };
  const start = 'release upload v1.4.0 --repo o/r --clobber';
  assert.deepEqual(run([setup, `${setup}.sha256`]), [
    `${start} ${setup} ${setup}.sha256`,
  ]);
  assert.deepEqual(
    run([setup, `${setup}.sha256`, `${setup}.sig`, 'latest-windows.json']),
    [`${start} ${setup} ${setup}.sha256 ${setup}.sig`, `${start} latest-windows.json`],
  );
});

test('the release notes say how this Windows installer was really made', () => {
  const release = '.github/workflows/release.yml';
  const write = runBlock(release, 'Add the Windows preview to the release notes');
  assert.match(
    job(release, 'windows-publish'),
    /SIGNED: \$\{\{ needs\.windows-sign\.result == 'success' \}\}\n/,
  );
  const cwd = mkdtempSync(join(tmpdir(), 'orchevia-windows-notes-'));
  mkdirSync(join(cwd, 'windows-files'));
  const body = join(cwd, 'body');
  const run = (signed) => {
    const result = execute(
      `gh() { if [ "$2" = view ]; then cat body; else cp "\${!#}" body; fi; }\n${write}`,
      {
        cwd,
        env: {
          PATH: process.env.PATH,
          GITHUB_REF_NAME: 'v1.4.0',
          GITHUB_REPOSITORY: 'o/r',
          SIGNED: signed,
          PUBLISHER: 'Example Ltd',
        },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    return readFileSync(body, 'utf8');
  };
  try {
    writeFileSync(body, '> Mac text\n\n## What changed\n\n* A change\n');
    let notes = run('false');
    assert.ok(notes.startsWith('> Mac text\n\n## What changed\n\n* A change\n'));
    assert.match(notes, /is not signed with a certificate/);
    assert.doesNotMatch(notes, /are signed by|Copies of/);
    // The run is repeated, now with a signature and an update list.
    writeFileSync(join(cwd, 'windows-files/latest-windows.json'), '{}');
    notes = run('true');
    assert.match(notes, /are signed by \*\*Example Ltd\*\*/);
    assert.match(notes, /Copies of 1\.2\.0 and later can install this version/);
    assert.doesNotMatch(notes, /not signed/);
    assert.equal(notes.match(/## Windows preview/g)?.length, 1);
    assert.equal(notes.match(/\* A change/g)?.length, 1);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('the Windows workflow reports on its own and can only read', () => {
  const windows = readFileSync('.github/workflows/windows.yml', 'utf8');
  assert.match(windows, /\npermissions:\n {2}contents: read\n/);
  assert.doesNotMatch(windows, /write|secrets\./);
  assert.doesNotMatch(readFileSync('.github/workflows/ci.yml', 'utf8'), /windows/i);
  // Tests never talk to the real service: only the installer gets its address.
  const [before, after] = windows.split('- name: Build the installer');
  assert.doesNotMatch(before, /ORCHEVIA_WORKSPACE_ORIGIN/);
  assert.match(after, /ORCHEVIA_WORKSPACE_ORIGIN/);
  // People try the unsigned installer. The one with a test signature stays here.
  const signed = after.indexOf('./scripts/package-windows.ps1');
  const installer = after.indexOf('name: orchevia-windows-x86_64-preview');
  const check = after.indexOf('run: ./scripts/verify-windows-app.ps1');
  assert.ok(installer > 0 && check > installer && signed > check);
  assert.match(windows, /windows-11:\n[^\n]*\n    needs: \[app\]/);
  assert.match(
    after.slice(signed),
    /verify-windows-app\.ps1 target\/release\/bundle -Publisher '[^']+' -Update\n/,
  );
  // Every script of the Windows release starts this workflow.
  assert.match(windows, /- 'scripts\/\*windows\*\.ps1'\n/);
});

test('CI result accepts skipped builds only on a verified main push', () => {
  const reuse = {
    ...passing,
    REUSED: 'true',
    MAIN_PUSH: 'true',
    FRONTEND_RESULT: 'skipped',
    RUST_CHANGED: 'false',
    RUST_RESULT: 'skipped',
    DESKTOP_CHANGED: 'false',
    DESKTOP_RESULT: 'skipped',
    MACOS_CHANGED: 'false',
    MACOS_RESULT: 'skipped',
  };
  assert.equal(execute(result, { env: reuse }).status, 0);
  for (const change of [
    { MAIN_PUSH: 'false' },
    { REUSED: 'false' },
    { REUSED: '' },
    { CHANGES_RESULT: 'failure' },
    { FRONTEND_RESULT: 'cancelled' },
    { RUST_RESULT: 'failure' },
    { DESKTOP_RESULT: 'cancelled' },
    { MACOS_RESULT: 'failure' },
    { RUST_CHANGED: 'true', RUST_RESULT: 'success' },
  ]) {
    assert.notEqual(execute(result, { env: { ...reuse, ...change } }).status, 0);
  }
  const ci = '.github/workflows/ci.yml';
  assert.match(job(ci, 'result'), /name: CI result\n[\s\S]+if: always\(\)/);
  assert.match(
    job(ci, 'result'),
    /github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/,
  );
  assert.match(job(ci, 'frontend'), /if: needs\.changes\.outputs\.reused != 'true'/);
  const changes = job(ci, 'changes');
  assert.match(
    changes,
    /node scripts\/ci-main\.mjs\n\s+else\n\s+node scripts\/ci-changes\.mjs/,
  );
  assert.match(changes, /git rev-parse 'HEAD\^\{tree\}'/);
  assert.ok(changes.includes("git rev-parse 'HEAD^1'"));
  assert.ok(
    changes.includes(
      'PR ${{ github.event.number }} on ${{ steps.paths.outputs.base }} tested ${{ steps.paths.outputs.tree }}',
    ),
  );
  for (const id of ['rust', 'desktop', 'macos'])
    assert.ok(job(ci, id).includes('name: Rust ${{ steps.compiler.outputs.cachekey }}'));
  assert.ok(changes.includes('RUST_KEY: ${{ steps.toolchain.outputs.cachekey }}'));
  for (const [id, key] of [
    ['core', 'core-checks'],
    ['desktop', 'desktop-checks'],
  ]) {
    assert.ok(
      changes.includes(
        `shared-key: ${key}\n          lookup-only: true\n          save-if: false`,
      ),
    );
    assert.ok(
      changes.includes(
        `steps.${id}.outcome == 'success' && steps.${id}.outputs.cache-hit == 'true'`,
      ),
    );
  }
});

test('tag checks and builds start together after the version check, publication needs both suites', () => {
  const file = '.github/workflows/release.yml';
  const settings = job(file, 'settings');
  assert.match(settings, /pnpm version:check "\$GITHUB_REF_NAME"/);
  assert.match(settings, /Select macOS signing mode/);
  // check-version.test.mjs exercises this script in a fixture with no dependencies.
  assert.equal(
    JSON.parse(readFileSync('package.json', 'utf8')).scripts['version:check'],
    'node scripts/check-version.mjs',
  );
  for (const id of ['interface', 'rust', 'build', 'windows-build'])
    assert.match(job(file, id), /needs: \[settings\]\n/);
  const ui = job(file, 'interface');
  for (const cmd of ['test:delivery', 'format:check', 'lint', 'typecheck', 'test'])
    assert.ok(ui.includes(`- run: pnpm ${cmd}\n`));
  const rust = job(file, 'rust');
  for (const cmd of [
    'fmt --all -- --check',
    'clippy -p orchevia-core --locked --all-targets -- -D warnings',
    'test -p orchevia-core --locked',
  ])
    assert.ok(rust.includes(`- run: cargo ${cmd}\n`));
  const build = job(file, 'build');
  assert.equal(build.match(/needs\.settings\.outputs\.macos_notarize/g)?.length, 3);
  assert.doesNotMatch(build, /needs\.validate/);
  const gate = job(file, 'validate');
  assert.match(gate, /needs: \[settings, interface, rust\]/);
  assert.match(gate, /needs\.settings\.outputs\.macos_notarize/);
  const checks = runBlock(file, 'Require both validation jobs');
  const env = { SETTINGS: 'success', INTERFACE: 'success', RUST: 'success' };
  assert.equal(execute(checks, { env }).status, 0);
  for (const key of Object.keys(env)) {
    assert.ok(gate.includes(`needs.${key.toLowerCase()}.result`));
    for (const state of ['skipped', 'cancelled', 'failure', ''])
      assert.notEqual(execute(checks, { env: { ...env, [key]: state } }).status, 0);
  }
  const publish = job(file, 'publish');
  assert.match(publish, /needs: \[validate, build\]/);
  assert.match(publish, /needs\.validate\.outputs\.macos_notarize/);
  assert.doesNotMatch(publish, /^    if:/m);
});

test('every job has a limit and failed jobs cannot save partial Rust caches', () => {
  for (const name of readdirSync('.github/workflows').filter((n) => n.endsWith('.yml'))) {
    const path = join('.github/workflows', name);
    const source = readFileSync(path, 'utf8');
    const jobs = source.split('\njobs:\n')[1];
    for (const [, id] of jobs.matchAll(/^  ([\w-]+):$/gm)) {
      const body = job(path, id);
      assert.match(body, /^    timeout-minutes: [1-9]\d?$/m, `${name}/${id}`);
    }
    assert.doesNotMatch(source, /cache-on-failure:/);
  }
});

test('closed PR cleanup deletes only verified merge caches and runs no PR code', () => {
  const file = '.github/workflows/cleanup.yml';
  const source = readFileSync(file, 'utf8');
  assert.match(
    source,
    /on:\n  push:\n    branches: \[main\]\n  schedule:\n    - cron: '37 \*\/4 \* \* \*'/,
  );
  assert.match(source, /group: closed-pr-caches\n  cancel-in-progress: false/);
  assert.match(source, /- name: Delete the closed PR merge caches\n        shell: bash/);
  assert.match(source, /permissions: \{\}/);
  assert.match(
    source,
    /permissions:\n      actions: write\n      pull-requests: read\n    steps:/,
  );
  assert.doesNotMatch(source, /uses:|checkout@|secrets\.|pull_request/);
  const script = runBlock(file, 'Delete the closed PR merge caches');
  assert.doesNotMatch(script, /\$\{\{/);
  const run = (refs, caches = '', state = 'closed', scenario = '') =>
    execute(
      `
      gh() {
        case "$2 $3" in
          '--paginate repos/example/project/actions/caches?per_page=100')
            printf '%s' "$REFS"
            [ "$SCENARIO" != failed-list ] ;;
          'repos/example/project/pulls/132 --jq')
            [ "$4" = .state ] || return 1
            printf '%s' "$STATE" ;;
          'repos/example/project/pulls/10 --jq') echo open ;;
          'repos/example/project/pulls/11 --jq') echo closed; return 1 ;;
          '--paginate repos/example/project/actions/caches?ref=refs/pull/132/merge&per_page=100')
            printf '%s' "$CACHES"
            [ "$SCENARIO" != failed-scope ] ;;
          '--paginate repos/example/project/actions/caches?ref=refs/pull/10/merge&per_page=100')
            printf '21\\trefs/pull/10/merge' ;;
          '--paginate repos/example/project/actions/caches?ref=refs/pull/11/merge&per_page=100')
            printf '22\\trefs/pull/11/merge' ;;
          '--method DELETE')
            echo "$*"
            if [ "$4" = repos/example/project/actions/caches/7 ]; then
              case "$SCENARIO" in
                reopen) STATE=open ;;
                fail) return 1 ;;
              esac
            fi ;;
          *) echo "Unexpected call $*" >&2; return 1 ;;
        esac
      }
      ${script}`,
      {
        env: {
          GITHUB_REPOSITORY: 'example/project',
          REFS: refs,
          CACHES: caches,
          STATE: state,
          SCENARIO: scenario,
        },
      },
    );
  const ref = 'refs/pull/132/merge';
  const rows = '7\trefs/pull/132/merge\n9\trefs/pull/132/merge';
  const ok = run(
    [ref, 'refs/heads/main', 'refs/tags/v1', 'refs/pull/10/merge', ref].join('\n'),
    rows,
  );
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(
    ok.stdout.trim(),
    'api --method DELETE repos/example/project/actions/caches/7\napi --method DELETE repos/example/project/actions/caches/9',
  );
  const reopened = run(ref, rows, 'closed', 'reopen');
  assert.equal(reopened.status, 0, reopened.stderr);
  assert.equal(
    reopened.stdout.trim(),
    'api --method DELETE repos/example/project/actions/caches/7',
  );
  const disappeared = run(ref, rows, 'closed', 'fail');
  assert.notEqual(disappeared.status, 0);
  assert.equal(disappeared.stdout, ok.stdout);
  assert.equal(run(ref).status, 0);
  assert.equal(run('').status, 0);
  for (const caches of [
    '7\trefs/heads/main',
    '9\trefs/pull/13/merge',
    'key\trefs/pull/132/merge',
  ]) {
    const bad = run(ref, caches);
    assert.notEqual(bad.status, 0);
    assert.equal(bad.stdout, '');
  }
  for (const value of ['', '0', '*', 'main', '1/merge', '1 2', '-a']) {
    const bad = run(`refs/pull/${value}/merge`, rows);
    assert.equal(bad.status, 0, bad.stderr);
    assert.equal(bad.stdout, '');
  }
  for (const scenario of ['failed-list', 'failed-scope']) {
    const bad = run(ref, rows, 'closed', scenario);
    assert.notEqual(bad.status, 0);
    assert.equal(bad.stdout, '');
  }
  for (const state of ['open', '', 'unknown']) {
    const bad = run(ref, rows, state);
    assert.equal(bad.stdout, '');
    assert.equal(bad.status, state === 'open' ? 0 : 1);
  }
  const failed = run('refs/pull/11/merge', rows);
  assert.notEqual(failed.status, 0);
  assert.equal(failed.stdout, '');
  const recover = run(['refs/pull/11/merge', ref].join('\n'), rows);
  assert.notEqual(recover.status, 0);
  assert.equal(recover.stdout, ok.stdout);
});
