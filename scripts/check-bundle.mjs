// Refuse a build that older web views cannot read. A regular expression that
// looks behind (`(?<=` or `(?<!`) is a syntax error in WebKit before Safari
// 16.4, so on such a Mac the window of Orchevia stays empty. No build target
// rewrites it.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const LOOKS_BEHIND = /\(\?<[=!]/g;

/** What is wrong with the scripts in `folder`, one line for each place. */
export function bundleProblems(folder) {
  const scripts = readdirSync(folder, { recursive: true }).filter((file) =>
    file.endsWith('.js'),
  );
  if (scripts.length === 0) return [`No script in ${folder}.`];
  return scripts.flatMap((file) => {
    const text = readFileSync(join(folder, file), 'utf8');
    return [...text.matchAll(LOOKS_BEHIND)].map(
      ({ index }) => `${file}: …${text.slice(Math.max(0, index - 40), index + 40)}…`,
    );
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const problems = bundleProblems(process.argv[2] ?? 'dist');
  if (problems.length > 0) {
    console.error('Macs before Safari 16.4 cannot read this build. Rewrite:');
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }
}
