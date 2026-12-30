import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { test } from 'node:test';

const script = resolve('scripts/verify-linux-install.sh');

// What happens in the containers needs real systems: the Linux workflow and the
// release do that. Here a stand-in for Docker answers for them.
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'orchevia-install-check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const path of ['bin', 'tmp', 'bundle/deb', 'bundle/appimage'])
    mkdirSync(join(dir, path), { recursive: true });
  writeFileSync(join(dir, 'bundle/deb/Orchevia_1.2.0_amd64.deb'), 'new');
  writeFileSync(join(dir, 'previous.deb'), 'old');
  writeFileSync(
    join(dir, 'bin/docker'),
    `#!/bin/bash
printf '%s\\n' "$*" >> '${dir}/calls'
[ "$1" = run ] || exit 0
while [ "$1" != -v ]; do shift; done
mount=\${2%%:*}
LC_ALL=en_US.UTF-8 ls "$mount" | sort -f | tr '\\n' ' ' > '${dir}/files'
if [[ "$*" == *"$BROKEN"* && -n "$BROKEN" ]]; then echo 'FAILED: no window'; exit 1; fi
echo checked
`,
    { mode: 0o755 },
  );
  const run = (args = [join(dir, 'bundle')], env = {}) =>
    spawnSync('bash', [script, ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${join(dir, 'bin')}${delimiter}${String(process.env.PATH)}`,
        TMPDIR: join(dir, 'tmp'),
        ...env,
      },
    });
  const read = (name) => readFileSync(join(dir, name), 'utf8');
  return { dir, run, read, leftovers: () => readdirSync(join(dir, 'tmp')) };
}

test('checks every promised system, and one that is too old', (t) => {
  const { dir, run, read, leftovers } = fixture(t);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const calls = read('calls').trim().split('\n');
  const checked = (mode) =>
    calls
      .filter((call) => call.endsWith(` ${mode}`))
      .map((call) => / (\S+) bash \/check\//.exec(call)?.[1])
      .sort();
  assert.deepEqual(checked('--clean'), ['debian:trixie', 'ubuntu:24.04', 'ubuntu:26.04']);
  assert.deepEqual(checked('--too-old'), ['debian:bookworm']);
  for (const call of calls.filter((line) => line.startsWith('run ')))
    assert.match(call, /^run --rm --name \S+ .*:\/check:ro /, 'nothing here is writable');
  assert.equal(
    read('files').trim(),
    'build-apt-repo.sh install.sh new.deb verify-linux-install.sh',
  );
  assert.equal(result.stdout.match(/^== .*: ok$/gm)?.length, 4);
  assert.deepEqual(leftovers(), []);

  // The AppImage and an older package join when they are there.
  writeFileSync(join(dir, 'bundle/appimage/Orchevia_1.2.0_amd64.AppImage'), 'image');
  assert.equal(run([join(dir, 'bundle'), join(dir, 'previous.deb')]).status, 0);
  assert.match(read('files'), /new\.deb Orchevia\.AppImage previous\.deb /);
});

test('one failing system fails the check, shows why and leaves nothing behind', (t) => {
  const { run, read, leftovers } = fixture(t);
  const result = run(undefined, { BROKEN: 'ubuntu:26.04' });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^== ubuntu:26\.04: FAILED\nFAILED: no window$/m);
  assert.equal(result.stdout.match(/^== .*: ok$/gm)?.length, 3);
  assert.match(read('calls'), /^rm -f( orchevia-check-\S+){4}$/m);
  assert.deepEqual(leftovers(), []);
});

test('gets the last release itself and believes only its own sums', (t) => {
  const { dir, run, read } = fixture(t);
  // This version and a newer one are no older version, and 1.1.10 has no files yet.
  const tags = ['v1.0.9', 'v1.1.10', 'v1.1.9', 'v1.2.0', 'v1.3.0', 'v1.1.11-rc.1'];
  writeFileSync(
    join(dir, 'bin/git'),
    `#!/bin/bash\nprintf 'sha\\trefs/tags/%s\\n' ${'${TAGS:-'}${tags.join(' ')}}\n`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(dir, 'bin/curl'),
    `#!/bin/bash
while [ "$1" != -o ]; do shift; done
printf '%s\\n' "$3" >> '${dir}/asked'
case $3 in *"/v1.1.10/"*) exit 22 ;; esac
case $2 in
  *.deb) printf released > "$2" ;;
  *) printf '%s  ./Orchevia-linux-x86_64.deb\n' "$SUM" > "$2" ;;
esac
[ "\${3##*/}" = "\${2##*/}" ]
`,
    { mode: 0o755 },
  );
  const bundle = join(dir, 'bundle');
  const sum = createHash('sha256').update('released').digest('hex');
  const wrong = run([bundle, 'latest'], { SUM: '0'.repeat(64) });
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.stderr, /not the one it published/);
  assert.equal(existsSync(join(dir, 'calls')), false);
  const right = run([bundle, 'latest'], { SUM: sum });
  assert.equal(right.status, 0, right.stderr);
  assert.match(read('files'), / previous\.deb /);
  const from = 'https://github.com/iazaran/orchevia/releases/download';
  assert.deepEqual(read('asked').trim().split('\n').slice(-3), [
    `${from}/v1.1.10/SHA256SUMS`,
    `${from}/v1.1.9/SHA256SUMS`,
    `${from}/v1.1.9/Orchevia-linux-x86_64.deb`,
  ]);
  const none = run([bundle, 'latest'], { SUM: sum, TAGS: 'v1.2.0' });
  assert.notEqual(none.status, 0);
  assert.match(none.stderr, /no release before 1\.2\.0 has its files/);
});

test('says what is missing before it starts a container', (t) => {
  const { dir, run } = fixture(t);
  const bundle = join(dir, 'bundle');
  for (const args of [[], [''], [bundle, join(dir, 'previous.deb'), 'more']]) {
    const result = run(args);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /usage: verify-linux-install\.sh/);
  }
  assert.match(run([join(dir, 'tmp')]).stderr, /expected a \.deb under/);
  assert.match(run([bundle, join(dir, 'none.deb')]).stderr, /there is no package/);
  // Only the folder of the tools it needs, without Docker and Podman.
  const tools = join(dir, 'tools');
  mkdirSync(tools);
  for (const name of ['bash', 'find']) {
    const found = String(process.env.PATH)
      .split(delimiter)
      .map((path) => join(path, name))
      .find((path) => existsSync(path));
    assert.ok(found, name);
    writeFileSync(join(tools, name), `#!${found}\nexec ${found} "$@"\n`, { mode: 0o755 });
  }
  const none = spawnSync('bash', [script, bundle], {
    encoding: 'utf8',
    env: { PATH: tools },
  });
  assert.notEqual(none.status, 0);
  assert.match(none.stderr, /needs Docker or Podman/);
  assert.equal(existsSync(join(dir, 'calls')), false);
});

// The part of the script that runs in a container, with a stand-in for the system: the
// windows on the screen, the app in a terminal and the person's folder.
function container(t, { windows, list = 'printf "My workflow\\n  id:     kept\\n"' }) {
  const dir = mkdtempSync(join(tmpdir(), 'orchevia-install-window-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const data = join(dir, '.local/share/dev.orchevia.app');
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, 'orchevia.db'), 'data');
  const [checks] = readFileSync(script, 'utf8').split('\ncase "${1:-}" in');
  const system = `
export DISPLAY=:1
install() { :; }
getent() { echo "person:x:1:1::${dir}:/bin/sh"; }
setsid() { exec /usr/bin/env setsid sleep 30; }
xwininfo() { cat <<'WINDOWS'
${windows.map((title) => `     0x200003 "${title}": ("orchevia" "Orchevia")  1280x800+0+0`).join('\n')}
WINDOWS
}
as_person() { shift 2; ${list}; }
`;
  return (what) =>
    spawnSync('bash', ['-c', `${checks}\n${system}\n${what}\necho passed`], {
      encoding: 'utf8',
      env: { ...process.env, VERIFY_STARTUP_SECONDS: '2', VERIFY_SETTLE_SECONDS: '0' },
    });
}
// The script starts the app with setsid, which only Linux provides.
const linux = { skip: process.platform !== 'linux' };

test(
  'the tray check reads the entire library cache and requires a successful lookup',
  linux,
  (t) => {
    const run = container(t, { windows: [] });
    const check = (output) =>
      run(`ldconfig() { [ "$*" = -p ] || return 2; ${output}; }\ncheck_tray_library`);
    const match = 'echo "\tlibayatana-appindicator3.so.1 (libc6,x86-64) => /lib/example"';
    // A cache larger than the pipe still has entries after the match.
    const found = check(`${match}; seq 1 500000`);
    assert.equal(found.status, 0, found.stderr);
    for (const output of [
      'echo "libayatana-appindicator3.so.10 (libc6)"',
      'echo "other-libayatana-appindicator3.so.1 (libc6)"',
    ]) {
      const failed = check(output);
      assert.equal(failed.status, 1);
      assert.match(failed.stderr, /library of the tray icon/);
    }
    const unreadable = check(`${match}; return 2`);
    assert.equal(unreadable.status, 1);
    assert.match(unreadable.stderr, /could not read the library cache/);
  },
);

test('only the app with its workflows counts as started', linux, (t) => {
  const start = 'start root orchevia';
  const works = container(t, { windows: ['Orchevia'] })(start);
  assert.equal(works.status, 0, works.stderr);
  assert.match(works.stdout, /passed/);

  // The window that says that the data could not be opened is no started app.
  const recovery = ['Orchevia could not open your data'];
  const failed = container(t, { windows: recovery })(start);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /could not open the person's data/);
  // And it has to be there for a damaged database.
  const damaged = 'start_with_damaged_data root orchevia';
  assert.equal(container(t, { windows: recovery })(damaged).status, 0);
  assert.equal(container(t, { windows: ['Orchevia'] })(damaged).status, 1);
});

test('the app has to read the workflow that was there before', linux, (t) => {
  const kept = "expected='My workflow'; start root orchevia";
  const windows = ['Orchevia'];
  assert.equal(container(t, { windows })(kept).status, 0);
  for (const list of [
    'echo "Sample workflow"',
    'echo "My workflow" && return 4',
    'return 4',
    ':',
  ]) {
    const result = container(t, { windows, list })(kept);
    assert.equal(result.status, 1, list);
    assert.match(result.stderr, /does not read the workflows/, list);
  }
});

test('the systems are the ones the README names', () => {
  const systems =
    /VERIFY_SYSTEMS-([^}]+)\}/.exec(readFileSync(script, 'utf8'))?.[1] ?? '';
  const names = systems
    .split(' ')
    .map((image) =>
      image.replace('debian:trixie', 'Debian 13').replace('ubuntu:', 'Ubuntu '),
    );
  assert.equal(names.length, 3);
  const readme = readFileSync('README.md', 'utf8').replace(/\s+/g, ' ');
  for (const name of names) assert.ok(readme.includes(name), name);
});

test('the package asks for no new package that would hold an update back', () => {
  const { deb } = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8')).bundle
    .linux;
  // A system that can run Orchevia always has this one.
  assert.deepEqual(deb.depends, ['libc6 (>= 2.38)']);
  // `apt upgrade` of Ubuntu 24.04 keeps the old version when a new recommendation
  // is not installed, and people do not notice.
  assert.equal(deb.recommends, undefined);
});
