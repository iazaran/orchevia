import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const files = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return files(path);
    return /\.tsx?$/.test(entry.name) && !entry.name.includes('.test.') ? [path] : [];
  });

it('uses no pattern that looks behind, which stops the whole app in older WebKit', () => {
  // Safari and the web view of macOS read these since 16.4 only.
  const found = files('src').filter((path) =>
    /\(\?<[=!]/.test(readFileSync(path, 'utf8')),
  );
  expect(found).toEqual([]);
});
