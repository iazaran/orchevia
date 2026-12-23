import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const version = JSON.parse(read('package.json')).version;
const versions = {
  'src-tauri/tauri.conf.json': JSON.parse(read('src-tauri/tauri.conf.json')).version,
  'src-tauri/Cargo.toml': /^version = "([^"]+)"/m.exec(read('src-tauri/Cargo.toml'))?.[1],
  'crates/core/Cargo.toml': /^version = "([^"]+)"/m.exec(
    read('crates/core/Cargo.toml'),
  )?.[1],
};
const lockedPackages = read('Cargo.lock').split('[[package]]');
for (const name of ['orchevia', 'orchevia-core']) {
  const locked = lockedPackages.find((entry) => entry.includes(`\nname = "${name}"\n`));
  versions[`Cargo.lock (${name})`] = /^version = "([^"]+)"/m.exec(locked ?? '')?.[1];
}
for (const [path, value] of Object.entries(versions)) {
  if (value !== version)
    throw new Error(`${path}: ${String(value)} must match ${version}`);
}
// Tauri refuses to build when an npm package and its Rust crate differ in
// major.minor, and automated updates can move one side without the other.
const npmLocked = (name) =>
  new RegExp(`^  '${name.replace(/[/.]/g, '\\$&')}@(\\d+\\.\\d+)\\.\\d+':`, 'm').exec(
    read('pnpm-lock.yaml'),
  )?.[1];
const crateLocked = (name) =>
  /^version = "(\d+\.\d+)\.\d+"/m.exec(
    lockedPackages.find((entry) => entry.includes(`\nname = "${name}"\n`)) ?? '',
  )?.[1];
// The highlights belong to the minor version. A patch keeps them.
const minor = version.split('.').slice(0, 2).join('.');
const highlights = {
  'README.md': /\*\*Version ([\d.]+)\*\*/.exec(read('README.md'))?.[1],
  'src/lib/whats-new.ts': /version: '([^']+)'/.exec(read('src/lib/whats-new.ts'))?.[1],
};
for (const [path, value] of Object.entries(highlights)) {
  if (value !== minor)
    throw new Error(`${path}: ${String(value)} must name the minor version ${minor}`);
}
const manifest = JSON.parse(read('package.json'));
const pairs = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })
  .map((name) =>
    name === '@tauri-apps/api'
      ? [name, 'tauri']
      : name.startsWith('@tauri-apps/plugin-')
        ? [name, `tauri-plugin-${name.slice('@tauri-apps/plugin-'.length)}`]
        : null,
  )
  .filter((pair) => pair !== null);
for (const [npm, crate] of pairs) {
  const [npmVersion, crateVersion] = [npmLocked(npm), crateLocked(crate)];
  if (npmVersion === undefined || npmVersion !== crateVersion)
    throw new Error(
      `${npm} ${String(npmVersion)} and ${crate} ${String(crateVersion)} must share major.minor`,
    );
}
const tag = process.argv[2];
if (tag !== undefined && tag !== `v${version}`) {
  throw new Error(`Release tag ${tag} must match v${version}`);
}
const prefix = `## [${version}] - `;
const entry = read('CHANGELOG.md')
  .split('\n')
  .find((line) => line.startsWith(prefix))
  ?.slice(prefix.length);
if (entry === 'Unreleased' && tag !== undefined) {
  throw new Error(`Date the changelog entry for ${version} before publishing ${tag}`);
}
if (entry !== 'Unreleased' && !/^\d{4}-\d{2}-\d{2}$/.test(entry ?? '')) {
  throw new Error(`CHANGELOG.md needs a date or Unreleased for ${version}`);
}
console.log(
  `Application versions match ${version}${tag === undefined ? '' : ` (${tag})`}`,
);
