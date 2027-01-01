import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeDocument } from '../lib/workflow-document';
import { validateWorkflowLocal } from '../lib/workflow';
import { BUILTIN_ADAPTERS, CUSTOM_CLI_PRESETS } from '../lib/agents';
import { AI_SERVICES } from '../lib/ai-services';
import { BUSINESS_APPS, isOwnApp } from '../lib/business-apps';
import { MCP_PRESETS } from '../lib/integrations';
import { builtinTemplates } from '../lib/templates';

const html = readFileSync('scripts/pages-redirect.html', 'utf8');
const page = new DOMParser().parseFromString(html, 'text/html');
const readme = readFileSync('README.md', 'utf8');
const latest = 'https://github.com/iazaran/orchevia/releases/latest/download/';
const installers = [
  'Orchevia-macos-arm64.dmg',
  'Orchevia-macos-x86_64.dmg',
  'Orchevia-linux-x86_64.AppImage',
  'Orchevia-linux-x86_64.deb',
];

function required<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`Missing ${what}`);
  return value;
}

describe('public documentation', () => {
  it('offers every installer and the checksums from the latest release', () => {
    for (const asset of [...installers, 'SHA256SUMS']) {
      expect(readme).toContain(`${latest}${asset}`);
    }
    // Links survive every release: no version-pinned download URLs to go stale.
    expect(html).not.toMatch(/\/releases\/download\/v/);
    expect(readme).not.toMatch(/\/releases\/download\/v/);
    expect(readme).toContain('sha256sum -c SHA256SUMS --ignore-missing');
    expect(readme).toContain('shasum -a 256 -c SHA256SUMS --ignore-missing');
  });

  it('states the numbers of AI CLIs, MCP setups and templates the app ships', () => {
    const clis = BUILTIN_ADAPTERS.length + CUSTOM_CLI_PRESETS.length;
    const hosted = AI_SERVICES.filter(
      (s) => s.local !== true && s.address !== '' && s.agent === undefined,
    );
    // The conversations are no app to connect.
    const apps = BUSINESS_APPS.filter((app) => !isOwnApp(app));
    const actions = apps.flatMap((app) => app.actions.filter((deed) => !deed.hidden));
    expect(readme).toContain(`${String(hosted.length)} hosted AI services`);
    expect(readme).toContain(
      `${String(apps.length)} business apps offer ${String(actions.length)} ready actions`,
    );
    expect(readme).toContain(`and ${String(clis - 7)} more`);
    expect(readme).toContain(`${String(MCP_PRESETS.length)} ready-made MCP setups`);
    expect(readme).toContain(`${String(builtinTemplates().length)} templates for code`);
  });

  it('keeps guide totals in sync with the desktop catalogs', () => {
    const agents = readFileSync('docs/agents.md', 'utf8');
    const integrations = readFileSync('docs/integrations.md', 'utf8');
    const setup = readFileSync('docs/getting-started.md', 'utf8');
    const templates = readFileSync('docs/memory.md', 'utf8');
    const cliCount = BUILTIN_ADAPTERS.length + CUSTOM_CLI_PRESETS.length;
    expect(agents).toContain(`${String(cliCount)} AI CLIs`);
    expect(integrations).toContain(`${String(MCP_PRESETS.length)} MCP setups`);
    expect(setup).toContain(`${String(MCP_PRESETS.length)} setups`);
    for (const text of [templates, setup])
      expect(text).toContain(`${String(builtinTemplates().length)} built-in templates`);
  });

  it('moves only the Pages homepage while preserving the signed apt feed', () => {
    expect(existsSync('docs/index.html')).toBe(false);
    const origin = 'https://orchevia.dev/';
    expect(
      page.querySelector('meta[http-equiv="refresh"]')?.getAttribute('content'),
    ).toBe('0;url=' + origin);
    expect(page.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(
      origin,
    );
    expect(page.querySelector('a')?.getAttribute('href')).toBe(origin);
    expect(page.querySelector('script')).toBeNull();
    expect(readme).toContain(origin + 'app');
    const pages = readFileSync('.github/workflows/pages.yml', 'utf8');
    expect(pages).toContain('cp scripts/pages-redirect.html _site/index.html');
    expect(pages).toContain('scripts/build-apt-repo.sh _site/apt');
    expect(readFileSync('.github/workflows/release.yml', 'utf8')).toContain(
      'ORCHEVIA_WORKSPACE_ORIGIN: https://orchevia.dev',
    );
  });

  it('gives macOS first-launch steps that work without notarization', () => {
    // macOS 15 dropped right-click → Open; Open Anyway or the xattr command remain.
    const text = readme;
    expect(text).toContain('Open Anyway');
    expect(text).toContain('xattr -dr com.apple.quarantine /Applications/Orchevia.app');
    expect(text).not.toMatch(/right-click/i);
  });

  it('keeps the documented signed apt commands usable', () => {
    const readmeApt = required(
      /```bash\n(wget -qO- https:\/\/iazaran\.github\.io\/orchevia\/apt[\s\S]*?)\n```/.exec(
        readme,
      )?.[1],
      'README apt block',
    );
    // Continuation lines keep every line readable without sideways scrolling.
    for (const line of readmeApt.split('\n'))
      expect(line.length, line).toBeLessThanOrEqual(90);
    // Only spaces may follow a continuation: a blank line would end the command.
    const commands = readmeApt.replace(/ \\\n[ \t]*/g, ' ').split('\n');
    expect(commands).toEqual([
      'wget -qO- https://iazaran.github.io/orchevia/apt/orchevia-archive-keyring.gpg | sudo tee /usr/share/keyrings/orchevia-archive-keyring.gpg > /dev/null',
      expect.stringMatching(
        /^echo ".*" ".*" \| sudo tee \/etc\/apt\/sources\.list\.d\/orchevia\.list$/,
      ),
      'sudo apt update && sudo apt install orchevia',
    ]);
    // echo joins its two arguments with one space: the same one-line source entry.
    const echoed = Array.from(
      required(commands[1], 'echo').matchAll(/"([^"]*)"/g),
      (m) => m[1],
    );
    // Both shells parse the snippet as pasted.
    for (const shell of ['bash', 'zsh'])
      if (spawnSync(shell, ['-c', 'true']).status === 0)
        expect(spawnSync(shell, ['-n', '-c', readmeApt]).status, shell).toBe(0);
    expect(echoed.join(' ')).toBe(
      'deb [arch=amd64 signed-by=/usr/share/keyrings/orchevia-archive-keyring.gpg] https://iazaran.github.io/orchevia/apt stable main',
    );
  });

  it('shows the .deb first, then an install script that matches the manual steps', () => {
    const order = [
      'sudo apt install ./Orchevia-linux-x86_64.deb',
      // A new Debian or Ubuntu has wget, not curl.
      'wget -O install.sh https://iazaran.github.io/orchevia/install.sh\nless install.sh\nsh install.sh',
      '| sudo tee /etc/apt/sources.list.d/orchevia.list',
    ].map((text) => readme.indexOf(text));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    const script = readFileSync('scripts/install.sh', 'utf8');
    for (const value of [
      'repository=https://iazaran.github.io/orchevia/apt',
      'keyring=/usr/share/keyrings/orchevia-archive-keyring.gpg',
      'list=/etc/apt/sources.list.d/orchevia.list',
    ])
      expect(script).toContain(`\n${value}\n`);
  });

  it('names only files the release publishes', () => {
    const release = readFileSync('.github/workflows/release.yml', 'utf8');
    for (const file of ['README.md', 'docs/getting-started.md']) {
      const names = Array.from(
        readFileSync(file, 'utf8').matchAll(/Orchevia-(?:linux|macos)-\w+\.[A-Za-z]+/g),
        ([name]) => name,
      );
      expect([...new Set(names)].sort()).toEqual([...installers].sort());
    }
    for (const name of installers) expect(release).toContain(name);
  });

  it('links to existing local guides and sections from Markdown', () => {
    const guides = readdirSync('docs').filter((name) => name.endsWith('.md'));
    const check = (file: string, target: string): void => {
      const [path, section] = target.split('#');
      const text = readFileSync(resolve(dirname(file), path ?? ''), 'utf8');
      if (!section) return;
      // Public guide links use unique headings with simple punctuation. A heading
      // with a new name keeps its old address, so that links from elsewhere work.
      const headings = [
        ...Array.from(text.matchAll(/^#+ (.+)$/gm), ([, title]) =>
          title
            ?.trim()
            .toLowerCase()
            .replace(/[^\w -]/g, '')
            .replaceAll(' ', '-'),
        ),
        ...Array.from(text.matchAll(/^<a id="([\w-]+)"><\/a>$/gm), ([, id]) => id),
      ];
      expect(headings, `${file} links to ${target}`).toContain(section);
    };
    for (const file of [
      'README.md',
      'ROADMAP.md',
      'SECURITY.md',
      ...guides.map((name) => `docs/${name}`),
    ]) {
      const body = readFileSync(file, 'utf8');
      for (const [, target] of body.matchAll(/\]\(([\w./-]+\.md(?:#[\w-]+)?)\)/g))
        if (target) check(file, target);
    }
  });

  it('ships the images in the README and guides with descriptions', () => {
    const doc = new DOMParser().parseFromString(readme, 'text/html');
    const images = doc.querySelectorAll<HTMLImageElement>('img[src^="./docs/"]');
    expect(images.length).toBeGreaterThan(0);
    for (const img of images) {
      expect(img.alt.trim()).not.toBe('');
      expect(existsSync(required(img.getAttribute('src'), 'image src'))).toBe(true);
    }
    for (const name of readdirSync('docs').filter((name) => name.endsWith('.md'))) {
      const guide = readFileSync(`docs/${name}`, 'utf8');
      for (const [, path] of guide.matchAll(/!\[[^\]]*\]\((?:\.\/)?(images\/[^)]+)\)/g)) {
        expect(existsSync(`docs/${String(path)}`), name).toBe(true);
      }
    }
  });

  it('imports the documented first workflow with a valid command and connected graph', () => {
    const workflow = decodeDocument(
      readFileSync('docs/examples/hello-workflow.json', 'utf8'),
      [],
      {},
    );
    expect(
      validateWorkflowLocal(workflow).filter((issue) => issue.severity === 'error'),
    ).toEqual([]);
    const command = workflow.nodes.find((node) => node.type === 'command');
    expect(command?.config.executable).toBe('echo');
    expect(command?.config.args).toEqual(['Hello from Orchevia']);
    expect(workflow.edges).toHaveLength(2);
    expect(workflow.nodes).toHaveLength(3);
  });
});
