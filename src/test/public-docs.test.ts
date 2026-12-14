import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decodeDocument } from '../lib/workflow-document';
import { validateWorkflowLocal } from '../lib/workflow';
import { BUILTIN_ADAPTERS, CUSTOM_CLI_PRESETS } from '../lib/agents';
import { MCP_PRESETS } from '../lib/integrations';
import { builtinTemplates } from '../lib/templates';

const html = readFileSync('docs/index.html', 'utf8');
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
    const install = required(page.querySelector('#install'), '#install');
    for (const asset of [...installers, 'SHA256SUMS']) {
      expect(install.querySelector(`a[href="${latest}${asset}"]`), asset).not.toBeNull();
      expect(readme).toContain(`${latest}${asset}`);
    }
    // Links survive every release: no version-pinned download URLs to go stale.
    expect(html).not.toMatch(/\/releases\/download\/v/);
    expect(readme).not.toMatch(/\/releases\/download\/v/);
    expect(readme).toContain('sha256sum -c SHA256SUMS --ignore-missing');
    expect(readme).toContain('shasum -a 256 -c SHA256SUMS --ignore-missing');
  });

  it('states the numbers of AI CLIs, MCP setups and templates the app ships', () => {
    const stats = new Map(
      Array.from(page.querySelectorAll('.stats > div'), (stat) => [
        stat.querySelector('span')?.textContent ?? '',
        Number(stat.querySelector('strong')?.textContent),
      ]),
    );
    const clis = BUILTIN_ADAPTERS.length + CUSTOM_CLI_PRESETS.length;
    expect(stats.get('AI CLIs ready to run')).toBe(clis);
    expect(stats.get('MCP setups with sign-in guides')).toBe(MCP_PRESETS.length);
    expect(stats.get('templates that run as shipped')).toBe(builtinTemplates().length);
    const mcp = `${String(MCP_PRESETS.length)} ready-made MCP setups`;
    expect(page.querySelector('#mcp-h')?.textContent).toContain(mcp);
    expect(readme).toContain(mcp);
    expect(html).toContain(`${String(MCP_PRESETS.length)} MCP setups and n8n`);
    expect(html).toContain(`${String(builtinTemplates().length)} templates for code`);
    // Every number the page and README give is today's.
    for (const stale of [/\b43 (ready-made )?MCP setups/, /\b21 templates/])
      for (const text of [html, readme]) expect(text).not.toMatch(stale);
  });

  it('keeps guide and roadmap totals in sync with the desktop catalogs', () => {
    const roadmap = readFileSync('ROADMAP.md', 'utf8');
    const setup = readFileSync('docs/getting-started.md', 'utf8');
    const templates = readFileSync('docs/memory.md', 'utf8');
    const cliCount = BUILTIN_ADAPTERS.length + CUSTOM_CLI_PRESETS.length;
    expect(roadmap).toContain(`${String(cliCount)} AI CLIs`);
    expect(roadmap).toContain(`${String(MCP_PRESETS.length)} MCP setups`);
    expect(setup).toContain(`${String(MCP_PRESETS.length)} setups`);
    for (const text of [templates, roadmap])
      expect(text).toContain(`${String(builtinTemplates().length)} built-in templates`);
  });

  it('shows only the current release and links to earlier releases on GitHub', () => {
    const version = (
      JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }
    ).version;
    const releaseLabels = Array.from(
      page.querySelectorAll('main .eyebrow, main summary'),
      (label) => label.textContent.trim(),
    ).filter((text) => /\b\d+\.\d+/.test(text));
    expect(releaseLabels).toEqual([`New in ${version}`]);
    const archive = page.querySelector(
      '#new a[href="https://github.com/iazaran/orchevia/releases"]',
    );
    expect(archive?.textContent).toMatch(/earlier releases/i);
    const tagged = Array.from(page.querySelectorAll('.new-tag'), (tag) =>
      tag.closest('section'),
    );
    expect(tagged.length).toBeGreaterThan(0);
    for (const section of tagged)
      expect(section?.querySelector('.eyebrow')?.textContent).toBe(`New in ${version}`);
    expect(readme).toContain(`**New in ${version}:**`);
    expect(readme.match(/\*\*New in /g)).toHaveLength(1);
  });

  it('gives macOS first-launch steps that work without notarization', () => {
    // macOS 15 dropped right-click → Open; Open Anyway or the xattr command remain.
    const install = required(page.querySelector('#install'), '#install');
    for (const text of [install.textContent, readme]) {
      expect(text).toContain('Open Anyway');
      expect(text).toContain('xattr -dr com.apple.quarantine /Applications/Orchevia.app');
      expect(text).not.toMatch(/right-click/i);
    }
  });

  it('gives the same apt commands on the page and in the README, short enough to read', () => {
    const pageApt = required(page.querySelector('#apt-code'), '#apt-code').textContent;
    const readmeApt = required(
      /```bash\n(curl -fsSL https:\/\/iazaran\.github\.io\/orchevia\/apt[\s\S]*?)\n```/.exec(
        readme,
      )?.[1],
      'README apt block',
    );
    expect(pageApt).toBe(readmeApt);
    // Continuation lines keep every line readable without sideways scrolling.
    for (const line of pageApt.split('\n'))
      expect(line.length, line).toBeLessThanOrEqual(90);
    // Only spaces may follow a continuation: a blank line would end the command.
    const commands = pageApt.replace(/ \\\n[ \t]*/g, ' ').split('\n');
    expect(commands).toEqual([
      'curl -fsSL https://iazaran.github.io/orchevia/apt/orchevia-archive-keyring.gpg | sudo tee /usr/share/keyrings/orchevia-archive-keyring.gpg > /dev/null',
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
        expect(spawnSync(shell, ['-n', '-c', pageApt]).status, shell).toBe(0);
    expect(echoed.join(' ')).toBe(
      'deb [arch=amd64 signed-by=/usr/share/keyrings/orchevia-archive-keyring.gpg] https://iazaran.github.io/orchevia/apt stable main',
    );
  });

  it('sizes the demo log to the workflow beside it and wraps install commands', () => {
    // Every top-level block for the selector, so later rules count too.
    const rule = (selector: string): string => {
      const pattern = new RegExp(
        `\n {6}${selector.replace(/[.]/g, '\\.')} \\{([^}]*)\\}`,
        'g',
      );
      const body = Array.from(html.matchAll(pattern), (match) => match[1]).join('\n');
      expect(body, selector).not.toBe('');
      return body;
    };
    // The first scenario's graph is far taller than the others; a fixed log
    // height left an empty strip under the log beside it.
    expect(rule('.demo-log')).not.toMatch(/(^|\s)height:/);
    expect(rule('.demo-log')).toMatch(/flex: 1 1 0;/);
    expect(rule('.demo-output')).toMatch(/display: flex;/);
    expect(rule('.demo-output')).toMatch(/flex-direction: column;/);
    expect(page.querySelector('.demo-output [data-demo-log]')).not.toBeNull();
    expect(rule('.install-code')).toMatch(/white-space: pre-wrap;/);
    expect(rule('.grid-2')).toMatch(/minmax\(0, 1fr\)/);
    expect(rule('.demo-graph')).toMatch(/minmax\(0, 1fr\)/);
    expect(rule('.demo-node .kind')).toContain('flex-wrap: wrap');
  });

  it('no longer describes the repository or downloads as private', () => {
    for (const text of [page.body.textContent, readme]) {
      expect(text).not.toMatch(/private for now|public soon|repository access/i);
    }
  });

  it('never polls the GitHub API from the public page', () => {
    expect(html).not.toContain('api.github.com');
  });

  it('points the hero download action at the install section', () => {
    expect(page.querySelector('.hero a[href="#install"]')).not.toBeNull();
  });

  it('offers working in-page navigation and a first-run guide', () => {
    for (const link of page.querySelectorAll('a[href^="#"]')) {
      const id = link.getAttribute('href')?.slice(1);
      expect(
        page.getElementById(id ?? ''),
        `Missing section ${String(id)}`,
      ).not.toBeNull();
    }
    for (const id of ['demo', 'generate', 'tour', 'workflows', 'authoring', 'install'])
      expect(page.getElementById(id), id).not.toBeNull();
    expect(page.querySelector('#faq details summary')).not.toBeNull();
    expect(page.querySelector('a[href$="/docs/getting-started.md"]')).not.toBeNull();
  });

  it('links to existing local guides and sections from Markdown and the site', () => {
    const guides = readdirSync('docs').filter((name) => name.endsWith('.md'));
    const check = (file: string, target: string): void => {
      const [path, section] = target.split('#');
      const text = readFileSync(resolve(dirname(file), path ?? ''), 'utf8');
      if (!section) return;
      // Public guide links use unique headings with simple punctuation.
      const headings = Array.from(text.matchAll(/^#+ (.+)$/gm), ([, title]) =>
        title
          ?.trim()
          .toLowerCase()
          .replace(/[^\w -]/g, '')
          .replaceAll(' ', '-'),
      );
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
    const root = 'https://github.com/iazaran/orchevia/blob/main/';
    for (const link of page.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      const href = link.getAttribute('href') ?? '';
      if (href.startsWith(root) && href.includes('.md'))
        check('README.md', href.slice(root.length));
    }
  });

  it('describes every image and ships every local image it references', () => {
    const images = Array.from(page.querySelectorAll('img'));
    expect(images.length).toBeGreaterThan(4);
    for (const image of images) {
      const src = image.getAttribute('src') ?? '';
      expect(image.getAttribute('alt')?.trim(), src).toBeTruthy();
      if (src.endsWith('.webp')) {
        const link = image.closest('a');
        expect(link?.getAttribute('href'), src).toBe(src);
        expect(
          page.getElementById(link?.getAttribute('aria-describedby') ?? ''),
          src,
        ).not.toBeNull();
      }
      for (const candidate of image.srcset.split(',').filter(Boolean)) {
        const path = candidate.trim().split(/\s+/)[0];
        expect(existsSync(`docs/${String(path)}`), candidate).toBe(true);
      }
      if (!/^https?:/.test(src)) expect(existsSync(`docs/${src}`), src).toBe(true);
    }
    for (const match of readme.matchAll(/src="\.\/(docs\/[^"]+)"/g))
      expect(existsSync(match[1] ?? ''), match[1]).toBe(true);
    const social = page
      .querySelector('meta[property="og:image"]')
      ?.getAttribute('content');
    expect(social).toBe('https://iazaran.github.io/orchevia/images/social-preview.jpg');
    expect(existsSync('docs/images/social-preview.jpg')).toBe(true);
  });

  it('shares the desktop tour across the README, website and guides', () => {
    const doc = new DOMParser().parseFromString(readme, 'text/html');
    const siteImages = new Map(
      Array.from(page.querySelectorAll<HTMLImageElement>('img[src$=".webp"]'), (img) => [
        img.getAttribute('src'),
        img.alt,
      ]),
    );
    const images = doc.querySelectorAll<HTMLImageElement>('img[src$=".webp"]');
    expect(images.length).toBeGreaterThan(0);
    for (const img of images) {
      const src = img.getAttribute('src')?.replace('./docs/', './');
      expect(siteImages.get(src ?? ''), src).toBe(img.alt);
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

describe('public page scripts', () => {
  const platform = Object.getOwnPropertyDescriptor(navigator, 'platform');

  function load(): void {
    document.documentElement.innerHTML = page.documentElement.innerHTML;
    for (const script of page.querySelectorAll('script:not([type])')) {
      // The page's own inline script, evaluated against the copied document.
      // eslint-disable-next-line @typescript-eslint/no-implied-eval
      const run = new Function(script.textContent) as () => void;
      run();
    }
  }
  const el = (selector: string): HTMLElement =>
    required(document.querySelector<HTMLElement>(selector), selector);
  const state = (node: string): string | undefined =>
    el(`[data-node="${node}"]`).dataset.state;

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    if (platform) Object.defineProperty(navigator, 'platform', platform);
    document.documentElement.innerHTML = '<head></head><body></body>';
  });

  it('recommends the installers for the visitor operating system', () => {
    Object.defineProperty(navigator, 'platform', {
      value: 'MacIntel',
      configurable: true,
    });
    load();
    expect(el('[data-download-cta]').textContent).toBe('Download for macOS');
    const recommended = Array.from(document.querySelectorAll('.download.recommended'));
    expect(recommended.map((card) => card.getAttribute('data-os'))).toEqual([
      'mac',
      'mac',
    ]);
  });

  it('shows one tour panel at a time and follows arrow keys', () => {
    load();
    expect(el('#panel-editor').hidden).toBe(false);
    expect(el('#panel-runs').hidden).toBe(true);
    el('#tab-runs').click();
    expect(el('#panel-runs').hidden).toBe(false);
    expect(el('#panel-editor').hidden).toBe(true);
    el('#tab-runs').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(el('#tab-usage').getAttribute('aria-selected')).toBe('true');
    expect(el('#panel-usage').hidden).toBe(false);
    for (const tab of document.querySelectorAll<HTMLElement>('#tour [role="tab"]')) {
      tab.click();
      const panel = el('#' + required(tab.getAttribute('aria-controls'), tab.id));
      expect(panel.getAttribute('aria-labelledby')).toBe(tab.id);
      expect(panel.hidden).toBe(false);
      expect(
        document.querySelectorAll('#tour [role="tabpanel"]:not([hidden])'),
      ).toHaveLength(1);
    }
    // Tab moves from the tab list into the visible panel.
    for (const panel of document.querySelectorAll<HTMLElement>('[role="tabpanel"]'))
      expect(panel.tabIndex, panel.id).toBe(0);
  });

  it('replays the run, waits for approval, loops once and opens the draft PR', async () => {
    load();
    el('[data-demo-run]').click();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state('plan')).toBe('succeeded');
    expect(state('approve')).toBe('paused');
    expect(state('implement')).toBe('idle');
    expect(el('[data-demo-approve]').hasAttribute('disabled')).toBe(false);

    el('[data-demo-approve]').click();
    await vi.advanceTimersByTimeAsync(30_000);
    for (const node of ['implement', 'tests', 'codex-review', 'fix', 'gate', 'pr', 'end'])
      expect(state(node), node).toBe('succeeded');
    expect(el('[data-node="codex-review"] .visits').textContent).toBe('×2');
    expect(el('[data-demo-stats]').textContent).toMatch(
      /^Succeeded · .* 7 agent attempts$/,
    );
    expect(el('[data-demo-log]').textContent).toContain('Draft PR #214 opened');
  });

  it('switches to the MCP research scenario and saves the brief after approval', async () => {
    load();
    el('[data-scenario="research"]').click();
    expect(el('[data-scenario="research"]').getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[data-node="codex-review"]')).toBeNull();
    expect(el('[data-node="fetch"]').textContent).toContain('MCP · Fetch');
    el('[data-demo-run]').click();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state('fetch')).toBe('succeeded');
    expect(state('docs')).toBe('succeeded');
    expect(state('approve')).toBe('paused');
    el('[data-demo-approve]').click();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state('save')).toBe('succeeded');
    expect(el('[data-demo-stats]').textContent).toMatch(
      /^Succeeded · .* 1 agent attempt$/,
    );
    // The scheduled digest needs no approval.
    el('[data-scenario="digest"]').click();
    el('[data-demo-run]').click();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state('end')).toBe('succeeded');
    expect(el('[data-demo-log]').textContent).toContain('Schedule fired');
  });

  it('reset abandons a paused run without resuming it', async () => {
    load();
    el('[data-demo-run]').click();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state('approve')).toBe('paused');
    el('[data-demo-reset]').click();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(state('approve')).toBe('idle');
    expect(state('implement')).toBe('idle');
    expect(el('[data-demo-approve]').hasAttribute('disabled')).toBe(true);
    expect(el('[data-demo-stats]').textContent).toBe('Ready');
  });
});
