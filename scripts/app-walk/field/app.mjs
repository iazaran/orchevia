// The finished app: starts and ends it, and gives it into the hands of a person.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { until, webkit } from '../page.mjs';
import { hands } from './hands.mjs';

/**
 * `folder` is a new folder for this walk. It becomes the home of the app, and `programs`
 * in it comes first where the app looks for programs.
 */
export function person({ program, port, folder, pictures, more = {} }) {
  const home = process.env.HOME;
  const programs = join(folder, 'programs');
  mkdirSync(programs, { recursive: true });
  const PATH = [programs, '/usr/local/bin', '/usr/bin', '/bin'].join(':');
  // The app asks the shell of the person for its folders with programs.
  for (const name of ['.bash_profile', '.bashrc'])
    writeFileSync(join(home, name), `export PATH='${PATH}'\n`);
  let app;
  let page;
  let over;
  const problems = [];

  async function open() {
    over = undefined;
    app = spawn(resolve(program), {
      cwd: folder,
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(
            ([name]) =>
              !/^(NVM|FNM|PNPM|npm_|CLAUDE|ANTHROPIC|OPENAI|CODEX|GH_|GITHUB_)/i.test(
                name,
              ),
          ),
        ),
        SHELL: '/bin/bash',
        PATH,
        LANG: 'en_GB.UTF-8',
        LC_ALL: 'en_GB.UTF-8',
        ...more,
        WEBKIT_INSPECTOR_HTTP_SERVER: `127.0.0.1:${port}`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const said = [];
    for (const stream of [app.stdout, app.stderr])
      stream.on('data', (data) => said.push(String(data)));
    const ended = new Promise((done) => {
      app.once('exit', (code, signal) => done(String(signal ?? code)));
      app.once('error', (error) => done(error.message));
    });
    void ended.then((how) => {
      over = how;
      writeFileSync(join(folder, 'said.txt'), said.join(''), { flag: 'a' });
    });
    page = await Promise.race([
      webkit(port, 'tauri://'),
      ended.then((how) => Promise.reject(new Error('The app ended: ' + how))),
    ]);
  }
  const at = hands({
    pictures,
    page() {
      if (over !== undefined) throw new Error('The app ended by itself: ' + over);
      return page;
    },
  });
  return {
    ...at,
    folder,
    programs,
    problems,
    open,
    /** Two questions to the core at the same moment, as two devices ask it. */
    async askTogether(...both) {
      await page.run((all) => {
        window.walkAnswers = undefined;
        Promise.allSettled(
          all.map(([name, given]) => window.__TAURI_INTERNALS__.invoke(name, given)),
        ).then((settled) => {
          window.walkAnswers = settled.map(({ status, reason }) =>
            status === 'fulfilled' ? { done: true } : { error: JSON.stringify(reason) },
          );
        });
      }, both);
      return until('both answers', 60, () => page.run(() => window.walkAnswers));
    },
    /** Ask the core of the app itself: only to check, or where the system has a window of its own. */
    async ask(command, args = {}) {
      await page.run(
        (name, given) => {
          window.walkAnswer = undefined;
          window.__TAURI_INTERNALS__.invoke(name, given).then(
            (value) => (window.walkAnswer = { value }),
            (error) => (window.walkAnswer = { error: JSON.stringify(error) }),
          );
        },
        command,
        args,
      );
      const answer = await until(command, 60, () => page.run(() => window.walkAnswer));
      if (answer.error !== undefined) throw new Error(`${command}: ${answer.error}`);
      return answer.value;
    },
    /** No AI but the stand-ins: an app of this computer can bring one of its own. */
    async onlyStandIns(names) {
      const found = await this.ask('detect_tools');
      for (const { id, installed, path } of found)
        if (names.includes(id) && installed && path !== join(programs, id))
          throw new Error(`The app would use a real program: ${path}`);
    },
    async quit() {
      problems.push(...page.problems);
      const ended = new Promise((done) => app.once('exit', done));
      page.close();
      app.kill('SIGTERM');
      await ended;
      page = undefined;
    },
    /** The power is gone: nothing can be finished or written. */
    async crash() {
      problems.push(...page.problems);
      const ended = new Promise((done) => app.once('exit', done));
      page.close();
      app.kill('SIGKILL');
      await ended;
      page = undefined;
    },
    async stop() {
      if (app && over === undefined) {
        const ended = new Promise((done) => app.once('exit', done));
        app.kill('SIGKILL');
        await ended;
      }
    },
  };
}
