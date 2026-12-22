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
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const source = readFileSync('scripts/install.sh', 'utf8');
const site = 'https://iazaran.github.io/orchevia/apt';
const debian = 'ID=debian\nVERSION_ID="13"\n';
const pinned = /^key_sha256=[0-9a-f]{64}$/m;
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/**
 * Runs a copy of the script whose system folders point into a temporary one,
 * with fake commands as its whole PATH, so it can never reach the real system.
 */
function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'orchevia-install-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, 'bin');
  const log = join(root, 'log');
  for (const dir of ['bin', 'tmp', 'etc/apt/sources.list.d', 'usr/share/keyrings'])
    mkdirSync(join(root, dir), { recursive: true });
  assert.match(source, pinned);
  const copy = source
    .replace(pinned, `key_sha256=${sha256('signing key')}`)
    .replaceAll('/etc/', `${root}/etc/`)
    .replaceAll('/usr/', `${root}/usr/`);
  const code = copy.replace(/^#.*$/gm, '').replaceAll(root, '');
  assert.deepEqual(
    [...new Set(code.match(/(?<![\w.:/])\/[a-z][\w./-]*/g))].sort(),
    [
      '/dev/null',
      '/etc/apt/sources.list.d/orchevia.list',
      '/etc/os-release',
      '/usr/share/keyrings/orchevia-archive-keyring.gpg',
    ],
    'The script names no other system path',
  );
  const script = join(root, 'install.sh');
  writeFileSync(script, copy);

  const command = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  };
  for (const tool of ['mktemp', 'rm', 'install', 'sha256sum']) {
    const real = [`/usr/bin/${tool}`, `/bin/${tool}`].find((path) => existsSync(path));
    assert.ok(real, `This test needs ${tool}`);
    symlinkSync(real, join(bin, tool));
  }
  command('id', 'echo "${FAKE_UID:-1000}"');
  command('dpkg', 'echo "${FAKE_ARCH:-amd64}"');
  command('sudo', 'echo "sudo $*" >>"$FAKE_LOG"\nexec "$@"');
  command(
    'apt-get',
    'echo "apt-get $*" >>"$FAKE_LOG"\n' +
      'case " $* " in *" ${FAKE_APT_FAILS:-none} "*) exit 100 ;; esac',
  );
  for (const [tool, option] of [
    ['curl', '-o'],
    ['wget', '-O'],
  ])
    command(
      tool,
      `echo "${tool} $*" >>"$FAKE_LOG"\n` +
        '[ -z "${FAKE_DOWNLOAD_FAILS:-}" ] || exit 22\n' +
        `while [ "$1" != ${option} ]; do shift; done\n` +
        'printf "%s" "${FAKE_KEY-signing key}" >"$2"',
    );
  writeFileSync(join(root, 'etc/os-release'), debian);

  const run = (env = {}, { args = [], piped = false } = {}) => {
    writeFileSync(log, '');
    const result = spawnSync('/bin/sh', piped ? [] : [script, ...args], {
      encoding: 'utf8',
      input: piped ? copy : '',
      env: { PATH: bin, TMPDIR: join(root, 'tmp'), FAKE_LOG: log, ...env },
    });
    return {
      status: result.status,
      output: result.stdout + result.stderr,
      log: readFileSync(log, 'utf8').replaceAll(root, '').split('\n').filter(Boolean),
    };
  };
  const installed = () => ({
    keyrings: readdirSync(join(root, 'usr/share/keyrings')),
    lists: readdirSync(join(root, 'etc/apt/sources.list.d')),
    leftovers: readdirSync(join(root, 'tmp')),
  });
  return { root, bin, copy, script, command, run, installed };
}

const nothing = { keyrings: [], lists: [], leftovers: [] };
const everything = {
  keyrings: ['orchevia-archive-keyring.gpg'],
  lists: ['orchevia.list'],
  leftovers: [],
};

test('the install script adds the signed repository and installs one package', (t) => {
  const box = sandbox(t);
  const first = box.run();
  assert.equal(first.status, 0, first.output);
  // The temporary folder has a new name each time.
  const steps = first.log.map((line) => line.replace(/\/tmp\/[^/ ]+/g, '/work'));
  assert.deepEqual(steps, [
    `curl --proto =https --tlsv1.2 -fsSL -o /work/key ${site}/orchevia-archive-keyring.gpg`,
    'sudo install -m 644 /work/key /usr/share/keyrings/orchevia-archive-keyring.gpg',
    'sudo install -m 644 /work/list /etc/apt/sources.list.d/orchevia.list',
    'sudo apt-get update',
    'apt-get update',
    'sudo apt-get install -y --no-remove orchevia',
    'apt-get install -y --no-remove orchevia',
  ]);
  assert.deepEqual(box.installed(), everything);
  const list = join(box.root, 'etc/apt/sources.list.d/orchevia.list');
  const keyring = join(box.root, 'usr/share/keyrings/orchevia-archive-keyring.gpg');
  assert.equal(
    readFileSync(list, 'utf8').replaceAll(box.root, ''),
    'deb [arch=amd64 signed-by=/usr/share/keyrings/orchevia-archive-keyring.gpg] ' +
      `${site} stable main\n`,
  );
  assert.equal(readFileSync(keyring, 'utf8'), 'signing key');
  // apt reads both files as another user.
  for (const path of [list, keyring]) assert.equal(statSync(path).mode & 0o777, 0o644);
  assert.match(first.output, /To remove it: {2}sudo apt remove orchevia/);

  // A second run, also through a pipe, ends in the same state.
  const before = readFileSync(list, 'utf8');
  for (const options of [{}, { piped: true }]) {
    const again = box.run({}, options);
    assert.equal(again.status, 0, again.output);
    assert.equal(again.log.length, first.log.length);
    assert.equal(readFileSync(list, 'utf8'), before);
    assert.deepEqual(box.installed(), everything);
  }
});

test('the install script works as root without sudo', (t) => {
  const box = sandbox(t);
  rmSync(join(box.bin, 'sudo'));
  const root = box.run({ FAKE_UID: '0' });
  assert.equal(root.status, 0, root.output);
  assert.deepEqual(box.installed(), everything);
  const user = box.run();
  assert.equal(user.status, 1);
  assert.match(user.output, /sudo is missing/);
  assert.deepEqual(user.log, []);
});

test('the install script accepts Debian and Ubuntu families only', (t) => {
  const box = sandbox(t);
  const release = join(box.root, 'etc/os-release');
  for (const text of [
    'ID=ubuntu\nID_LIKE=debian\n',
    'NAME="Linux Mint"\nID=linuxmint\nID_LIKE="ubuntu debian"\n',
  ]) {
    writeFileSync(release, text);
    assert.equal(box.run().status, 0, text);
  }
  rmSync(join(box.root, 'usr/share/keyrings/orchevia-archive-keyring.gpg'));
  rmSync(join(box.root, 'etc/apt/sources.list.d/orchevia.list'));
  const refuse = (env, message) => {
    const result = box.run(env);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, message);
    assert.deepEqual(result.log, [], 'It stops before it downloads or changes anything');
    assert.deepEqual(box.installed(), nothing);
  };
  for (const text of ['ID=fedora\n', 'ID=arch\nID_LIKE="archlinux"\n', '']) {
    writeFileSync(release, text);
    refuse({}, /not Debian, Ubuntu or based on them/);
  }
  rmSync(release);
  refuse({}, /not Debian, Ubuntu or based on them/);
  writeFileSync(release, debian);
  refuse({ FAKE_ARCH: 'arm64' }, /needs an x86_64 system/);
  rmSync(join(box.bin, 'curl'));
  rmSync(join(box.bin, 'wget'));
  refuse({}, /curl and wget are missing/);
});

test('the install script uses wget on a system without curl', (t) => {
  const box = sandbox(t);
  rmSync(join(box.bin, 'curl'));
  const result = box.run();
  assert.equal(result.status, 0, result.output);
  assert.match(
    result.log[0],
    /^wget -q --https-only -O \/tmp\/[^/]+\/key https:\/\/[^ ]+\/orchevia-archive-keyring\.gpg$/,
  );
  assert.deepEqual(box.installed(), everything);
});

test('the install script changes nothing unless exactly the known key arrives', (t) => {
  const box = sandbox(t);
  const wrong = [
    { FAKE_DOWNLOAD_FAILS: '1' },
    { FAKE_KEY: '' },
    { FAKE_KEY: '<html>Not found</html>' },
    { FAKE_KEY: 'signing key and another one' },
  ];
  const refused = () => {
    for (const env of wrong) {
      const result = box.run(env);
      assert.equal(result.status, 1);
      assert.match(result.output, /Nothing was changed/);
      assert.equal(result.log.length, 1);
    }
  };
  refused();
  assert.deepEqual(box.installed(), nothing);
  // An installation that works keeps its key.
  assert.equal(box.run().status, 0);
  refused();
  assert.deepEqual(box.installed(), everything);
  const keyring = join(box.root, 'usr/share/keyrings/orchevia-archive-keyring.gpg');
  assert.equal(readFileSync(keyring, 'utf8'), 'signing key');
});

test('Pages publishes a key only with the script that knows it', (t) => {
  const pages = readFileSync('.github/workflows/pages.yml', 'utf8');
  const check = /^ +digest=\$\(sha256sum[\s\S]*?^ +\}$/m.exec(pages)?.[0];
  assert.ok(check);
  const root = mkdtempSync(join(tmpdir(), 'orchevia-pages-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['_site/apt', 'scripts'])
    mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, '_site/apt/orchevia-archive-keyring.gpg'), 'a key');
  const publish = (digest) => {
    writeFileSync(
      join(root, 'scripts/install.sh'),
      source.replace(pinned, `key_sha256=${digest}`),
    );
    return spawnSync('bash', ['-ec', check], { cwd: root, encoding: 'utf8' });
  };
  assert.equal(publish(sha256('a key')).status, 0);
  const refused = publish(sha256('another key'));
  assert.equal(refused.status, 1);
  assert.ok(refused.stdout.includes(`key_sha256=${sha256('a key')}`));
});

test('the install script stops at the first step that fails', (t) => {
  const box = sandbox(t);
  const update = box.run({ FAKE_APT_FAILS: 'update' });
  assert.equal(update.status, 1);
  assert.match(update.output, /could not update its package lists/);
  assert.ok(!update.log.some((line) => line.includes('apt-get install')));
  const install = box.run({ FAKE_APT_FAILS: 'install' });
  assert.equal(install.status, 1);
  assert.match(install.output, /could not install Orchevia/);
  assert.doesNotMatch(install.output, /Orchevia is installed/);
  // A refused password: sudo itself fails.
  box.command('sudo', 'echo "sudo $*" >>"$FAKE_LOG"\nexit 1');
  const refused = box.run();
  assert.notEqual(refused.status, 0);
  assert.equal(refused.log.filter((line) => line.startsWith('sudo')).length, 1);
  assert.deepEqual(box.installed().leftovers, []);
});

test('the install script does nothing with options or when it arrives incomplete', (t) => {
  const box = sandbox(t);
  const options = box.run({}, { args: ['--help'] });
  assert.equal(options.status, 1);
  assert.match(options.output, /has no options/);
  assert.deepEqual(options.log, []);
  // A download that breaks off never runs the steps it already holds.
  const lines = box.copy.trimEnd().split('\n');
  assert.equal(lines.at(-1), 'main "$@"');
  for (let length = 1; length < lines.length; length += 1) {
    writeFileSync(box.script, lines.slice(0, length).join('\n'));
    assert.deepEqual(box.run().log, [], `after ${String(length)} lines`);
  }
  assert.deepEqual(box.installed(), nothing);
});

test('Pages serves the install script next to the apt repository', () => {
  const pages = readFileSync('.github/workflows/pages.yml', 'utf8');
  assert.match(pages, /^ +cp scripts\/install\.sh _site\/install\.sh$/m);
  // Both triggers: the push to main and the pull request.
  assert.equal(pages.match(/^ +- 'scripts\/install\.sh'$/gm)?.length, 2);
  assert.match(pages, /^ +run: sh -n scripts\/install\.sh$/m);
  // Every download is over HTTPS.
  assert.doesNotMatch(source, /http:\/\//);
  assert.equal(source.split('\n')[0], '#!/bin/sh');
});
