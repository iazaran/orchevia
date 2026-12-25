/** Apps of the public MCP registry. Mirrors `crates/core/src/app_registry.rs`. */

export interface AppValue {
  variable: string;
  help: string;
  /** Arguments that are only right together with this value. */
  args?: string[];
}

export interface RegistryApp {
  id: string;
  name: string;
  about: string;
  /** `example.com` or `github.com/example`: whom the registry checked. */
  publisher: string;
  website: string;
  updated: string;
  /** The site that gets what steps send. Empty for a program on this computer. */
  host: string;
  command: string;
  args: string[];
  needed: AppValue[];
  optional: AppValue[];
  /** Parts of `args` that the person replaces. */
  placeholders: string[];
}

/** The arguments with those of each optional value that has a key now. */
export function argsWithKeys(
  app: RegistryApp,
  args: readonly string[],
  keys: Readonly<Record<string, string>>,
): string[] {
  let next = [...args];
  for (const { variable, args: own = [] } of app.optional) {
    if (own.length === 0) continue;
    const at = next.findIndex((_, i) => own.every((arg, j) => next[i + j] === arg));
    const chosen = Object.hasOwn(keys, variable) && keys[variable] !== '';
    if (chosen && at < 0) next = [...next, ...own];
    if (!chosen && at >= 0) next.splice(at, own.length);
  }
  return next;
}

/** An app that was saved before: a header goes with the key that it carried. */
export function argsWithoutKeys(
  args: readonly string[],
  gone: readonly string[],
): string[] {
  const next = [...args];
  for (const variable of gone) {
    const at = next.findIndex(
      (arg, i) => arg === '--header' && next[i + 1]?.includes(`\${${variable}}`) === true,
    );
    if (at >= 0) next.splice(at, 2);
  }
  return next;
}

const SAMPLES: RegistryApp[] = [
  {
    id: 'com.example/calendar',
    name: 'Calendar',
    about: 'Events and free times of your calendar.',
    publisher: 'example.com',
    website: 'https://example.com',
    updated: '2026-12-01',
    host: 'mcp.example.com',
    command: 'npx',
    args: ['-y', 'mcp-remote', 'https://mcp.example.com/mcp'],
    needed: [],
    optional: [
      {
        variable: 'ORCHEVIA_CALENDAR_KEY',
        help: 'Only needed for a shared calendar.',
        args: ['--header', 'Authorization:Bearer ${ORCHEVIA_CALENDAR_KEY}'],
      },
    ],
    placeholders: [],
  },
  {
    id: 'io.github.someone/calendar-files',
    name: 'Calendar files',
    about: 'Reads calendar files in one folder.',
    publisher: 'github.com/someone',
    website: 'https://github.com/someone/calendar-files',
    updated: '2026-06-01',
    host: '',
    command: 'npx',
    args: ['-y', 'calendar-files@1.2.0', '<folder>'],
    needed: [],
    optional: [],
    placeholders: ['<folder>'],
  },
];

/** For the browser preview, which contacts nobody. */
export function mockRegistryApps(query: string): RegistryApp[] {
  const words = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  if (words.length === 0) throw new Error('Enter a word to search for.');
  if (words.every((word) => word.length < 2))
    throw new Error('Enter at least two letters.');
  return SAMPLES.filter((app) =>
    words.every((word) =>
      `${app.id} ${app.name} ${app.about}`.toLowerCase().includes(word),
    ),
  );
}
