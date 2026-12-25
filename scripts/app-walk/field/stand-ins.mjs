// The AIs, GitHub and the test destination of the field walk. All of them are small
// programs on this computer.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { destination } from '../../../comparison/destination.mjs';

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const lines = (file) =>
  existsSync(file)
    ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
    : [];

/** Puts programs named `claude`, `codex` and `gh` into the folder that the app searches first. */
export async function standIns(programs, folder) {
  const ai = join(folder, 'ai');
  const gh = join(folder, 'gh');
  for (const one of [programs, ai, gh]) mkdirSync(one, { recursive: true });
  const server = destination();
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const address = `http://127.0.0.1:${server.address().port}`;

  const program = (name, file, ...first) => {
    const path = join(programs, name);
    const words = [process.execPath, here(file), ...first].map((one) => `'${one}'`);
    writeFileSync(path, `#!/bin/sh\nexec ${words.join(' ')} "$@"\n`);
    chmodSync(path, 0o755);
  };
  program('claude', './ai-program.mjs', 'claude', ai);
  program('codex', './ai-program.mjs', 'codex', ai);
  program('gh', './gh-program.mjs', address, gh);

  const ask = async (path, method = 'GET', body = undefined) => {
    const response = await fetch(address + path, {
      method,
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return response.json();
  };
  const flag = (name, on) =>
    on ? writeFileSync(join(gh, name), '') : rmSync(join(gh, name), { force: true });
  return {
    /** What the AIs answer from now on: `{ who, to: [words of the question], says }`. */
    answer: (all) => writeFileSync(join(ai, 'answers.json'), JSON.stringify(all)),
    /** Every question that an AI got so far. */
    questions: () => lines(join(ai, 'questions.jsonl')),
    /** What was posted, as the destination has it. */
    comments: async () => (await ask('/comments')).comments,
    /** How often the app told `gh` to post. */
    posts: () =>
      lines(join(gh, 'calls.jsonl')).filter(({ args }) => args[1] === 'comment'),
    change: (version) => ask('/change', 'PUT', { version }),
    /** The next comment arrives, but the answer does not, and then GitHub is away. */
    async loseTheNextAnswer() {
      flag('away-after-a-loss', true);
      await ask('/lose', 'POST');
    },
    back() {
      flag('away-after-a-loss', false);
      flag('away', false);
    },
    stop: () => new Promise((done) => server.close(done)),
  };
}
