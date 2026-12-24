import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

// GitHub's Linux computers have PowerShell, many others do not. Signatures exist
// on Windows only, so a stand-in answers for them here. The Windows workflow does
// the same steps with a real signature.
const powershell =
  spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0'], { encoding: 'utf8' }).status ===
  0;
const options = { skip: powershell ? false : 'PowerShell is not installed' };
const scripts = [
  'windows-signature.ps1',
  'sign-windows.ps1',
  'package-windows.ps1',
  'verify-windows-app.ps1',
].map((name) => resolve('scripts', name));

// The file's text is its signature: "<status>|<publisher>|<time or nothing>".
const standIn = `
function global:Get-AuthenticodeSignature([string] $LiteralPath) {
  $status, $name, $time = (Get-Content -LiteralPath $LiteralPath -Raw).Trim() -split '\\|'
  $signer = [pscustomobject]@{ Name = $name }
  $signer | Add-Member ScriptMethod GetNameInfo { param($kind, $issuer) $this.Name }
  [pscustomobject]@{
    Status = $status; StatusMessage = 'stand-in'; SignerCertificate = $signer
    TimeStamperCertificate = $(if ($time) { $time } else { $null })
  }
}`;
const run = (command, env = {}, cwd = process.cwd()) =>
  spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', command], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
function folder() {
  const dir = mkdtempSync(join(tmpdir(), 'orchevia-windows-sign-'));
  mkdirSync(join(dir, 'temp'));
  return dir;
}

test('every PowerShell script of the Windows release can be read', options, () => {
  for (const script of scripts) {
    const result = run(
      `$errors = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${script}', [ref]$null, [ref]$errors); $errors | Out-Host; exit $errors.Count`,
    );
    assert.equal(result.status, 0, `${script}: ${result.stdout}${result.stderr}`);
  }
});

test(
  'only a valid signature of the expected publisher with a timestamp passes',
  options,
  () => {
    const dir = folder();
    const file = join(dir, 'setup.exe');
    const problem = (content, publisher = 'Example Ltd') => {
      writeFileSync(file, content);
      const result = run(
        `${standIn}; . '${scripts[0]}'; Get-SignatureProblem '${file}' '${publisher}'`,
      );
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    try {
      assert.equal(problem('Valid|Example Ltd|2026'), '');
      assert.match(problem('NotSigned||'), /has no valid signature \(NotSigned\)/);
      assert.match(problem('HashMismatch|Example Ltd|2026'), /HashMismatch/);
      assert.match(problem('NotTrusted|Example Ltd|2026'), /NotTrusted/);
      assert.match(
        problem('Valid|Other Ltd|2026'),
        /signed by 'Other Ltd', not by 'Example Ltd'/,
      );
      // Part of the name, or other capitals, is another publisher.
      assert.match(problem('Valid|Example Ltd Fake|2026'), /not by/);
      assert.match(problem('Valid|example ltd|2026'), /not by/);
      assert.match(problem('Valid|Example Ltd|'), /without a timestamp/);
      assert.match(problem('Valid|Example Ltd|2026', ''), /no publisher was given/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  'a file is signed by the chosen service and replaced only when that worked',
  options,
  () => {
    const dir = folder();
    const tool = join(dir, 'sign');
    const calls = join(dir, 'calls');
    writeFileSync(
      tool,
      `#!/bin/bash
printf '%s\\n' "$@" > '${calls}'
folder= name=
while [ $# -gt 0 ]; do
  case $1 in --base-directory) folder=$2 ;; *.exe | *.dll) name=$1 ;; esac
  shift
done
[ -f "$folder/$name" ] || exit 4
printf '%s' "$FAKE_SIGNATURE" > "$folder/$name"
exit "\${FAKE_EXIT:-0}"
`,
      { mode: 0o755 },
    );
    const artifact = {
      WINDOWS_SIGN_ENDPOINT: 'https://weu.codesigning.azure.net',
      WINDOWS_SIGN_ACCOUNT: 'account',
      WINDOWS_SIGN_PROFILE: 'profile',
    };
    const sign = (name, env = {}) => {
      const file = join(dir, name);
      writeFileSync(file, 'NotSigned||');
      rmSync(calls, { force: true });
      const result = run(`${standIn}; & '${scripts[1]}' '${file}'`, {
        TMPDIR: join(dir, 'temp'),
        WINDOWS_SIGN_TOOL: tool,
        WINDOWS_SIGN_PUBLISHER: 'Example Ltd',
        FAKE_SIGNATURE: 'Valid|Example Ltd|2026',
        ...artifact,
        ...env,
      });
      assert.deepEqual(
        readdirSync(join(dir, 'temp')).filter((entry) => entry.startsWith('orchevia-')),
        [],
        'no copy is left behind',
      );
      return { ...result, content: readFileSync(file, 'utf8') };
    };
    try {
      let result = sign('Orchevia_1.2.0_x64-setup.exe');
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.content, 'Valid|Example Ltd|2026');
      let used = readFileSync(calls, 'utf8').split('\n');
      assert.deepEqual(used.slice(0, 8), [
        'code',
        'artifact-signing',
        '--artifact-signing-endpoint',
        'https://weu.codesigning.azure.net',
        '--artifact-signing-account',
        'account',
        '--artifact-signing-certificate-profile',
        'profile',
      ]);
      for (const [option, value] of [
        ['--azure-credential-type', 'azure-cli'],
        ['--timestamp-url', 'http://timestamp.acs.microsoft.com'],
        ['--file-digest', 'SHA256'],
      ])
        assert.equal(used[used.indexOf(option) + 1], value, option);

      // makensis hands over the uninstaller under a temporary name.
      result = sign('nsu4F2.tmp');
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.content, 'Valid|Example Ltd|2026');
      assert.ok(readFileSync(calls, 'utf8').includes('\norchevia.exe\n'));
      result = sign('nsis_tauri_utils.dll');
      assert.ok(readFileSync(calls, 'utf8').includes('\norchevia.dll\n'));

      result = sign('setup.exe', {
        WINDOWS_SIGN_KEY_VAULT_URL: 'https://example.vault.azure.net',
        WINDOWS_SIGN_KEY_VAULT_CERTIFICATE: 'code-signing',
      });
      assert.equal(result.status, 0, result.stderr);
      used = readFileSync(calls, 'utf8').split('\n');
      assert.deepEqual(used.slice(0, 6), [
        'code',
        'azure-key-vault',
        '--azure-key-vault-url',
        'https://example.vault.azure.net',
        '--azure-key-vault-certificate',
        'code-signing',
      ]);

      for (const [env, says] of [
        [{ FAKE_EXIT: '3' }, /refused .*exit code 3/s],
        [{ FAKE_SIGNATURE: 'NotSigned||' }, /no valid signature/],
        [{ FAKE_SIGNATURE: 'Valid|Other Ltd|2026' }, /not by/],
        [{ FAKE_SIGNATURE: 'Valid|Example Ltd|' }, /without a timestamp/],
        [{ WINDOWS_SIGN_PUBLISHER: '' }, /no publisher was given/],
        [
          { WINDOWS_SIGN_TEST_CERTIFICATE: 'ABC', GITHUB_REF_TYPE: 'tag' },
          /never signed with a test certificate/,
        ],
      ]) {
        result = sign('setup.exe', env);
        assert.notEqual(result.status, 0, JSON.stringify(env));
        assert.match(result.stderr.replace(/\s+\|?\s*/g, ' '), says);
        assert.equal(result.content, 'NotSigned||', 'the file stays as it was');
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  'packaging signs with the script of this checkout and nothing older',
  options,
  () => {
    const dir = folder();
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'pnpm'),
      '#!/bin/bash\n[ ! -e target/release/bundle/nsis ] || exit 9\nprintf \'%s\\n\' "$@" > args\ncp "${!#}" config.json\nexit "${FAKE_EXIT:-0}"\n',
      { mode: 0o755 },
    );
    const env = { PATH: `${bin}:${String(process.env.PATH)}`, TMPDIR: join(dir, 'temp') };
    const pack = (extra = {}) => run(`& '${scripts[2]}'`, { ...env, ...extra }, dir);
    try {
      assert.match(pack().stderr, /Build the app/);
      mkdirSync(join(dir, 'target/release/bundle/nsis'), { recursive: true });
      writeFileSync(join(dir, 'target/release/orchevia.exe'), 'app');
      writeFileSync(join(dir, 'target/release/bundle/nsis/old-setup.exe'), 'old');
      const result = pack();
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(readFileSync(join(dir, 'args'), 'utf8').split('\n').slice(0, 6), [
        'tauri',
        'bundle',
        '--ci',
        '--bundles',
        'nsis',
        '--config',
      ]);
      const { signCommand } = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'))
        .bundle.windows;
      assert.deepEqual(signCommand, {
        cmd: 'pwsh',
        args: ['-NoProfile', '-NonInteractive', '-File', scripts[1], '%1'],
      });
      assert.notEqual(pack({ FAKE_EXIT: '7' }).status, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
