// The Vite plugin that lets the interface speak the language of the person.
// `vite.config.ts`, `vitest.config.ts` and other projects that build this
// `src` use it: `plugins: [languages(), react()]`.
import { dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';
import { compile } from './compile.mjs';

const SOURCE = realpathSync(fileURLToPath(new URL('../../src', import.meta.url)));
const RUNTIME = SOURCE + sep + ['lib', 'language'].join(sep);

/** Line by line, because a compiled file keeps its lines. */
const sameLines = (code, file) => ({
  version: 3,
  sources: [file],
  sourcesContent: [code],
  names: [],
  mappings: code
    .split('\n')
    .map((_, at) => (at === 0 ? 'AAAA' : 'AACA'))
    .join(';'),
});

export function languages() {
  return {
    name: 'orchevia-languages',
    enforce: 'pre',
    transform(code, id) {
      const file = id.split('?')[0].split('/').join(sep);
      if (
        !file.endsWith('.tsx') ||
        file.endsWith('.test.tsx') ||
        !file.startsWith(SOURCE + sep)
      )
        return null;
      let runtime = relative(dirname(file), RUNTIME).split(sep).join('/');
      if (!runtime.startsWith('.')) runtime = `./${runtime}`;
      const out = compile(code, file, { runtime });
      return out === null ? null : { code: out, map: sameLines(code, file) };
    },
  };
}
