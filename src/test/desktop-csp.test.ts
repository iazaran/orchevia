import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import config from '../../src-tauri/tauri.conf.json';
import { getBackend } from '../lib/backend';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

/** Sources one directive allows, with the `default-src` fallback browsers use. */
function sources(policy: string, directive: string): string[] {
  const entries = new Map(
    policy.split(';').map((part) => {
      const [name = '', ...values] = part.trim().split(/\s+/);
      return [name, values] as const;
    }),
  );
  return entries.get(directive) ?? entries.get('default-src') ?? [];
}

const { csp, devCsp } = config.app.security;
const release = {
  tag_name: 'v99.0.0',
  html_url: 'https://github.com/iazaran/orchevia/releases/tag/v99.0.0',
  assets: [],
};

describe('installed desktop content policy', () => {
  beforeEach(() => {
    Object.assign(window, { __TAURI_INTERNALS__: {} });
    // The webview refuses a request the policy does not list, like the
    // installed app. The mock UI has no policy, so it cannot show this.
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const { origin } = new URL(input instanceof Request ? input.url : input);
        return sources(csp, 'connect-src').includes(origin)
          ? Promise.resolve(new Response(JSON.stringify(release)))
          : Promise.reject(new TypeError(`Refused to connect to ${origin}`));
      }),
    );
  });
  afterEach(() => {
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    vi.unstubAllGlobals();
    invoke.mockReset();
  });

  it('lets the installed app check for updates', async () => {
    invoke.mockImplementation((cmd: string) =>
      cmd === 'latest_release'
        ? Promise.resolve(release)
        : Promise.reject(new Error(`Unexpected ${cmd}`)),
    );
    const result = await getBackend().checkForUpdate();
    expect(result.updateAvailable).toBe(true);
    expect(result.latest.version).toBe('99.0.0');
    // The computer's own request needs no wider policy.
    expect(fetch).not.toHaveBeenCalled();
    invoke.mockRejectedValue('Could not reach GitHub to check for updates.');
    await expect(getBackend().checkForUpdate()).rejects.toBe(
      'Could not reach GitHub to check for updates.',
    );
  });

  it('keeps network requests out of the UI', () => {
    // `updates.ts` serves the browser preview (`pnpm dev`) only. A new direct
    // request needs a native command, or an exact origin in `connect-src`.
    const direct = readdirSync('src', { recursive: true, encoding: 'utf8' })
      .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
      .filter((name) =>
        /\bfetch\(|new (?:WebSocket|EventSource|XMLHttpRequest)\b|sendBeacon\(|= fetch\b/.test(
          readFileSync(`src/${name}`, 'utf8'),
        ),
      );
    expect(direct).toEqual(['lib/updates.ts']);
    expect(sources(csp, 'connect-src')).toEqual([
      "'self'",
      'ipc:',
      'http://ipc.localhost',
    ]);
    for (const policy of [csp, devCsp]) {
      expect(sources(policy, 'default-src')).toEqual(["'self'"]);
      expect(sources(policy, 'frame-src')).toEqual(["'none'"]);
    }
    expect(sources(csp, 'script-src')).toEqual(["'self'"]);
  });

  it('embeds only documents the app created itself', () => {
    // PDF previews use a blob. `data:` would let any markup embed a document.
    for (const policy of [csp, devCsp])
      expect(sources(policy, 'object-src')).toEqual(['blob:']);
  });
});
