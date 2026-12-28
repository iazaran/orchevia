import { readdirSync, readFileSync } from 'node:fs';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RunTimeline } from './components/RunTimeline';
import { ThemeToggle } from './components/ThemeToggle';
import type { StoredNodeResult, StoredRun, Workflow } from './lib/workflow';

// Vitest blanks CSS imports, so read the real stylesheet.
const css = readFileSync('src/styles.css', 'utf8');

let sheet: HTMLStyleElement;

beforeEach(() => {
  sheet = document.createElement('style');
  sheet.textContent = css;
  document.head.append(sheet);
});

afterEach(() => {
  sheet.remove();
});

/** The closest ancestor that absolutely positioned children are placed against. */
function containingBlock(element: Element): Element | null {
  for (let node = element.parentElement; node !== null; node = node.parentElement) {
    if (getComputedStyle(node).position !== 'static') return node;
  }
  return null;
}

it('never lets the window itself scroll', () => {
  expect(getComputedStyle(document.documentElement).overflow).toBe('hidden');
  expect(getComputedStyle(document.body).overflow).toBe('hidden');
});

it('keeps hidden timeline labels inside the timeline on a long run', () => {
  // v0.1.22: each "Step N:" label had no positioned ancestor, so on a long
  // run the last ones sat far below the app and the window scrolled into
  // blank space after the End step.
  const ids = Array.from({ length: 33 }, (_, index) => `n${String(index + 1)}`);
  const workflow: Workflow = {
    schemaVersion: 6,
    id: 'w',
    name: 'W',
    edges: [],
    nodes: ids.map((id) => ({
      id,
      type: 'command',
      label: id,
      position: { x: 0, y: 0 },
      config: {},
    })),
  };
  const run: StoredRun = {
    id: 'r',
    workflowId: 'w',
    status: 'succeeded',
    startedAt: '2026-10-23T00:00:00Z',
    finishedAt: '2026-10-23T00:00:33Z',
  };
  const results: StoredNodeResult[] = ids.map((nodeId, index) => ({
    id: index + 1,
    runId: 'r',
    nodeId,
    status: 'succeeded',
    stdout: '',
    stderr: '',
    startedAt: run.startedAt,
    finishedAt: run.finishedAt ?? run.startedAt,
    durationMs: 1000,
  }));
  const { container } = render(
    <div className="view">
      <RunTimeline run={run} workflow={workflow} results={results} />
    </div>,
  );
  const view = container.querySelector('.view');
  expect(view).not.toBeNull();
  if (view === null) return;
  expect(getComputedStyle(view).position).toBe('relative');
  const timeline = container.querySelector('.timeline-rows')!;
  expect(getComputedStyle(timeline).overflow).not.toMatch(/scroll|auto/);
  const labels = container.querySelectorAll('.sr-only');
  expect(labels).toHaveLength(33);
  for (const label of labels) {
    expect(getComputedStyle(label).position).toBe('absolute');
    expect(containingBlock(label)).toBe(container.querySelector('.timeline-rows'));
  }
});

it('stacks a confirmation above the dialog that asked for it', () => {
  const { container } = render(
    <>
      <div className="modal-backdrop" role="dialog" />
      <div className="modal-backdrop" role="alertdialog" />
    </>,
  );
  const [dialog, confirm] = container.querySelectorAll('.modal-backdrop');
  expect(dialog).toBeDefined();
  expect(confirm).toBeDefined();
  if (dialog === undefined || confirm === undefined) return;
  expect(Number(getComputedStyle(confirm).zIndex)).toBeGreaterThan(
    Number(getComputedStyle(dialog).zIndex),
  );
});

/** The declarations of the first top-level rule for exactly this selector. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`).exec(css);
  if (match?.[1] === undefined) throw new Error(`No rule for ${selector}`);
  return match[1];
}

it('separates run history from details along the current split direction', () => {
  const selector = '.runs-layout > .run-details:not(:empty)';
  expect(rule(selector)).toContain('border-inline-start: 1px solid var(--border)');
  const media = Array.from(sheet.sheet?.cssRules ?? []).filter(
    (item): item is CSSMediaRule => item instanceof CSSMediaRule,
  );
  const stacked = media.find(
    (item) =>
      item.conditionText === '(max-width: 900px)' &&
      item.cssText.includes('.runs-layout'),
  );
  expect(stacked?.cssText).toContain(selector);
  expect(stacked?.cssText).toContain('border-inline-start: 0');
  expect(stacked?.cssText).toContain('border-block-start: 1px solid var(--border)');
  // At 901px the list moves beside the timeline, leaving the latter just 300px.
  expect(
    media.some(
      (item) =>
        item.conditionText === '(max-width: 1000px)' &&
        item.cssText.includes('.timeline-row'),
    ),
  ).toBe(true);
});

it('scrolls only the padded dialog body and contains scroll at its edges', () => {
  expect(rule('.modal-card')).toContain('overflow: hidden');
  expect(rule('.modal-body')).toContain('overflow: auto');
  expect(rule('.modal-body')).toContain('overscroll-behavior: contain');
  expect(rule('.modal-body')).toContain('padding:');
  expect(rule('.modal-backdrop')).toContain('overscroll-behavior: contain');
});

it('leaves the same space above and below every Settings section heading', () => {
  expect(rule('.settings-section-head')).toContain('padding: 14px var(--page-gutter);');
});

it('fills the sidebar theme switch with three equal options', () => {
  render(<ThemeToggle theme="dark" setTheme={() => {}} />);
  const group = screen.getByRole('radiogroup', { name: 'Theme' });
  expect(group).toHaveClass('segmented-fill');
  expect(getComputedStyle(group).width).toBe('100%');
  const options = screen.getAllByRole('radio');
  expect(options).toHaveLength(3);
  for (const option of options) {
    expect(getComputedStyle(option).flexGrow).toBe('1');
    // A zero basis is what makes them equal: "auto" sizes each by its label.
    expect(['0', '0px', '0%']).toContain(getComputedStyle(option).flexBasis);
  }
});

it('lines every page title and body up in one full-width column', () => {
  // v0.4.0 capped some panels at 760, 980 or 1100 px and left others full
  // width, so pages looked left-aligned on one screen and stretched on the next.
  const { container } = render(
    <div className="view playbooks-view">
      <p className="section-hint">Why</p>
      <div className="section-actions" />
      <div className="empty-state" />
    </div>,
  );
  const view = container.firstElementChild as HTMLElement;
  // The title bar and the view use the same gutter, set once on .main. No page
  // is capped and centred any more: every one fills the window like Workflows.
  expect(rule('.main')).toContain('--page-gutter: 24px');
  expect(css).not.toContain('--page-max');
  expect(css).not.toMatch(/\.workflow-topbar \{[^}]*padding/);
  expect(rule('.view')).toMatch(/padding: 24px var\(--page-gutter\) 32px/);
  expect(rule('.topbar')).toMatch(/padding: 12px var\(--page-gutter\)/);
  expect(rule('.update-banner')).toContain('var(--page-gutter)');
  // No view centres itself with inline padding of its own.
  expect(css).not.toMatch(/\.[a-z-]*view[^{]*\{[^}]*padding-inline:/);
  const actions = view.querySelector('.section-actions') as HTMLElement;
  expect(['normal', 'flex-start', 'start', '']).toContain(
    getComputedStyle(actions).justifyContent,
  );
  expect(rule('.section-actions')).not.toMatch(/margin-left|margin-inline|auto/);
  const empty = view.querySelector('.empty-state') as HTMLElement;
  expect(getComputedStyle(empty).marginLeft).toBe('0px');
  // Only running text keeps a reading width; boxes use the whole column.
  expect(
    getComputedStyle(view.querySelector('.section-hint') as HTMLElement).maxWidth,
  ).toBe('var(--measure)');
  for (const selector of [
    '.empty-state',
    '.notice',
    '.run-list',
    '.inbox-list',
    '.usage-chart-panel',
    '.home-view',
    '.setup-check-profiles',
  ])
    expect(rule(selector), selector).not.toMatch(/max-width/);
  expect(css).not.toMatch(/\.section-panel\b/);
  expect(css).not.toMatch(/\.ability-cli \{[^}]*max-width/);
});

it('styles section headings in one place instead of per view', () => {
  for (const file of readdirSync('src/components')) {
    if (!file.endsWith('.tsx') || file.includes('.test.')) continue;
    const source = readFileSync(`src/components/${file}`, 'utf8');
    expect(source, file).not.toMatch(/<h2[^>]*style=\{\{[^}]*fontSize: 14/);
    expect(source, file).not.toMatch(/className="section-row"/);
  }
});

it('draws skipped steps as finished work, never as the empty track', () => {
  // v0.3.1 painted skipped steps the grey of the empty bar, so a finished run
  // read "100%" over a bar that looked a third empty.
  expect(rule('.seg-skipped')).toContain('var(--success)');
  expect(rule('.run-progress-bar')).toContain('background: var(--bg-3)');
});

it('keeps General setup and help actions reachable in short windows', () => {
  render(
    <div className="view settings-view">
      <section className="settings-about" aria-label="About Orchevia">
        <button>Run setup again</button>
      </section>
    </div>,
  );
  const about = screen.getByRole('region', { name: 'About Orchevia' });
  expect(getComputedStyle(about).flexShrink).toBe('0');
});

it('keeps the scrolled library in place while measuring shorter natural card heights', async () => {
  const { container } = render(
    <main>
      <div className="view" data-testid="library">
        <div className="tool-grid">
          <div className="tool-card">Saved template</div>
          <div className="tool-card">Another template</div>
        </div>
      </div>
    </main>,
  );
  const view = screen.getByTestId('library');
  view.scrollTop = 800;
  const short = screen.getByText('Saved template');
  short.style.minHeight = '180px';
  Object.defineProperty(short, 'offsetHeight', {
    get: () => {
      // A layout read without the shared height temporarily shortens the page.
      if (!short.style.minHeight) view.scrollTop = 590;
      return 90;
    },
  });
  Object.defineProperty(screen.getByText('Another template'), 'offsetHeight', {
    value: 180,
  });
  const { alignCards } = await import('./lib/card-layout');
  alignCards(container);
  expect(view.scrollTop).toBe(800);
  expect(short.style.minHeight).toBe('180px');
});

it('uses one short entrance for page headings and leaves individual cards still', () => {
  render(
    <>
      <div className="topbar">
        <h1>Templates</h1>
        <span className="topbar-sub">Intro</span>
      </div>
      <div className="settings-section-copy">Agents</div>
      <div className="view">
        <button className="app-suggestion">Connect</button>
      </div>
    </>,
  );
  const entrance = getComputedStyle(screen.getByText('Templates')).animation;
  expect(entrance).toContain('reveal-detail');
  expect(getComputedStyle(screen.getByText('Intro')).animation).toBe(entrance);
  expect(getComputedStyle(screen.getByText('Agents')).animation).toBe(entrance);
  expect(getComputedStyle(screen.getByText('Connect')).animation).not.toContain(
    'rise-in',
  );
});

it('matches collapsed card heights across groups and can shrink after reflow', async () => {
  const { container } = render(
    <main>
      <div className="tool-grid">
        <div className="mcp-pair">
          <div className="tool-card">First</div>
          <p>Extra details</p>
        </div>
      </div>
      <div className="tool-grid">
        <div className="tool-card">Second</div>
      </div>
      <div className="tool-card">Other content</div>
    </main>,
  );
  const cards = Array.from(container.querySelectorAll<HTMLElement>('.tool-card'));
  let tall = 173;
  cards.forEach((c, i) =>
    Object.defineProperty(c, 'offsetHeight', {
      get: () => (i === 0 ? 92 : i === 1 ? tall : 600),
    }),
  );
  const { alignCards } = await import('./lib/card-layout');
  alignCards(container);
  expect(cards[0]?.style.minHeight).toBe('173px');
  expect(cards[1]?.style.minHeight).toBe('173px');
  expect(cards[2]?.style.minHeight).toBe('');
  tall = 64;
  alignCards(container);
  expect(cards[1]?.style.minHeight).toBe('92px');
  // On a phone they are one below the other, and each keeps its own height.
  vi.stubGlobal('innerWidth', 375);
  alignCards(container);
  expect(cards.map((c) => c.style.minHeight)).toEqual(['', '', '']);
  vi.unstubAllGlobals();
});

it('keeps graph backgrounds and focus controls legible with an explicit app theme', () => {
  const canvas = rule('.canvas-wrap');
  expect(canvas).toContain('--xy-background-color: var(--bg-0)');
  expect(canvas).toContain('--xy-controls-button-color: var(--text-1)');
  expect(rule('.workflows-layout[data-panel] .inspector')).toContain('z-index: 1');
});

it('gives fingers room on a phone or tablet', () => {
  // A paired phone shows this interface. With a mouse nothing changes.
  const touch = Array.from(sheet.sheet?.cssRules ?? []).find(
    (item): item is CSSMediaRule =>
      item instanceof CSSMediaRule && item.conditionText === '(pointer: coarse)',
  );
  const first = touch?.cssRules[0]?.cssText ?? '';
  expect(first).toContain('min-height: 44px');
  for (const control of ['.btn', '.filter-chip', '.switch', '.modal-dismiss'])
    expect(first, control).toContain(control);
});

it('keeps space between buttons that stand next to each other', () => {
  document.body.innerHTML = `
    <section class="device-alerts"><div class="row" id="alerts"></div></section>
    <section class="tool-card"><div class="row" id="unsaved"></div></section>
    <div class="device-manager"><div class="row" id="devices"></div></div>
    <button class="btn output-toggle"></button><button class="btn output-toggle" id="follow"></button>`;
  for (const id of ['alerts', 'unsaved', 'devices']) {
    const style = getComputedStyle(document.getElementById(id)!);
    expect([id, style.display, style.flexWrap, style.gap]).toEqual([
      id,
      'flex',
      'wrap',
      '8px',
    ]);
  }
  expect(
    getComputedStyle(document.getElementById('follow')!).getPropertyValue(
      'margin-inline-start',
    ),
  ).toBe('8px');
});

it('follows the reading direction', () => {
  // The map is a drawing: its places stay where they are.
  const drawn = /react-flow|canvas|orchevia-node/;
  for (const [, selector = '', body = ''] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g))
    if (!drawn.test(selector)) {
      expect(body, selector).not.toMatch(
        /text-align: (left|right)|(margin|padding|border)-(left|right)|(^|\s)(left|right):/,
      );
      // `margin: 18px 60px 16px 24px` names both sides as well.
      for (const [all, right, left] of body.matchAll(
        /(?:margin|padding): [\w.-]+ ([\w.-]+) [\w.-]+ ([\w.-]+);/g,
      ))
        expect(left, `${selector.trim()} { ${all} }`).toBe(right);
    }
});

it('shows where the keyboard is on the map', () => {
  expect(rule('.react-flow__node.selectable:focus-visible .orchevia-node')).toMatch(
    /outline: 3px solid/,
  );
  expect(
    rule('.react-flow__edge.selectable:focus-visible .react-flow__edge-path'),
  ).toMatch(/stroke: /);
});

it('gives fingers 44 pixels', () => {
  const [, touch = ''] = /\(pointer: coarse\) \{\s*:is\(([^{]*)\) \{/.exec(css) ?? [];
  expect(touch).toContain('.segmented-option');
  for (const file of readdirSync('src/components').filter((one) => one.endsWith('.css')))
    for (const [, selector = '', body = ''] of readFileSync(
      `src/components/${file}`,
      'utf8',
    ).matchAll(/([^{}]+)\{([^{}]*)\}/g))
      if (/min-height: (3\d|4[0-3])px/.test(body) && body.includes('cursor: pointer'))
        expect(touch, file).toContain(selector.trim());
});

it('keeps the tools of the map on a phone', () => {
  const layout = document.createElement('div');
  layout.className = 'workflows-layout';
  layout.innerHTML = '<div class="compact-tools"></div>';
  document.body.append(layout);
  const shown = (): string =>
    getComputedStyle(layout.firstElementChild as Element).display;
  layout.dataset.panel = 'map';
  expect(shown()).toBe('block');
  layout.dataset.panel = 'steps';
  expect(shown()).toBe('none');
  layout.remove();
});

it('shows with a soft background where an opened part begins and ends', () => {
  const { container } = render(
    <>
      <details>
        <summary>Closed</summary>
      </details>
      <details open>
        <summary>Open</summary>
      </details>
      <details open className="input-details">
        <summary>Open, with a style of its own</summary>
      </details>
      <details open className="playbook-section">
        <summary>A box already</summary>
      </details>
      <details open className="field-hint">
        <summary>Only some more words</summary>
      </details>
    </>,
  );
  // The test page has no colours of a variable, so the padding tells where it counts.
  const area = [...container.querySelectorAll('details')].map(
    (one) => getComputedStyle(one).paddingBottom === '10px',
  );
  expect(area).toEqual([false, true, true, false, false]);
  expect(css).toMatch(
    /details\[open\]:where\([^{]*\{[^}]*background: var\(--opened-bg\)/,
  );
});

/** A colour of the theme as red, green, blue and how much it covers. */
function colour(name: string, theme: ':root' | "[data-theme='light']"): number[] {
  const all = readFileSync('src/brand.css', 'utf8') + css;
  const own = theme === ':root' ? '' : rule(theme);
  const value = (key: string): string => {
    const found =
      new RegExp(`--${key}: ([^;]+);`).exec(own) ??
      new RegExp(`--${key}: ([^;]+);`).exec(all);
    if (found?.[1] === undefined) throw new Error(`No colour ${key}`);
    const other = /^var\(--([\w-]+)\)$/.exec(found[1]);
    return other?.[1] === undefined ? found[1] : value(other[1]);
  };
  const text = value(name);
  if (text.startsWith('rgba(')) return text.slice(5, -1).split(',').map(Number);
  const hex = /^#([\da-f]{6})$/i.exec(text)?.[1] ?? '';
  if (hex === '') throw new Error(`Cannot read ${text}`);
  return [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16)).concat(1);
}

it.each([':root', "[data-theme='light']"] as const)(
  'keeps hints easy to read on an opened part inside another in %s',
  (theme) => {
    const over = (top: number[], under: number[]): number[] =>
      [0, 1, 2].map(
        (at) => (top[at] ?? 0) * (top[3] ?? 1) + (under[at] ?? 0) * (1 - (top[3] ?? 1)),
      );
    const light = (one: number[]): number => {
      const [r = 0, g = 0, b = 0] = one.slice(0, 3).map((part) => {
        const share = part / 255;
        return share <= 0.03928 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const soft = colour('opened-bg', theme);
    for (const surface of ['bg-0', 'bg-1', 'bg-2']) {
      const twice = over(soft, over(soft, colour(surface, theme)));
      const [high = 0, low = 0] = [light(colour('text-2', theme)), light(twice)].sort(
        (a, b) => b - a,
      );
      expect((high + 0.05) / (low + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  },
);
