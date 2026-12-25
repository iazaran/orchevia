// Phones beside the computer: a local copy of the web service, a password store for the
// app, and Chrome windows of the size of a phone. Everything runs on this computer and
// keeps its data in the folder of the walk. The service has one invented account.
import { spawn } from 'node:child_process';
import { mkdirSync, openSync, readFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { chromium, pause, until } from '../page.mjs';
import { hands } from './hands.mjs';
import { DEVICES } from './words.mjs';

const API = 'http://127.0.0.1:8787';
const SITE = 'http://127.0.0.1:5173';

/** Runs inside the page: answer a question like the page does, or past its limits. */
function answerPast(answer) {
  window.walkAnswer = undefined;
  const file = performance
    .getEntriesByType('resource')
    .map(({ name }) => name)
    .find((name) => /\/@fs\/.*\/src\/lib\/backend\.ts/.test(name));
  // The page of a phone that may only look asks nothing. A changed page could.
  const has = Set.prototype.has;
  void import(file)
    .then(({ getBackend }) => {
      Set.prototype.has = function (value) {
        return value === 'approve_run' || has.call(this, value);
      };
      try {
        return getBackend().approveRun(
          answer.runId,
          answer.approved,
          undefined,
          answer.expectedApprovalId,
          answer.reviewed,
        );
      } finally {
        Set.prototype.has = has;
      }
    })
    .then(
      () => (window.walkAnswer = { done: true }),
      (error) => (window.walkAnswer = { error: String(error?.message ?? error) }),
    );
}

/** `service` is a folder with a copy of the service and what it needs to run. */
export async function startDevices({ service, folder, pictures, port }) {
  const logs = join(folder, 'devices');
  mkdirSync(logs, { recursive: true });
  const running = [];
  const start = (name, command, args, { input, ...options } = {}) => {
    const log = openSync(join(logs, `${name}.txt`), 'a');
    const child = spawn(command, args, {
      ...options,
      // A group of its own, so that the end takes its helpers with it.
      detached: true,
      stdio: [input === undefined ? 'ignore' : 'pipe', log, log],
    });
    child.on('error', () => {});
    if (input !== undefined) child.stdin.end(input);
    running.push(child);
    return child;
  };
  const { scripts } = JSON.parse(readFileSync(join(service, 'package.json'), 'utf8'));
  const own = (name, more) =>
    start(name.replace(':', '-'), 'sh', ['-c', `${scripts[name]} ${more}`], {
      cwd: service,
      env: {
        ...process.env,
        CI: '1',
        WRANGLER_SEND_METRICS: 'false',
        PATH: [join(service, 'node_modules/.bin'), process.env.PATH].join(delimiter),
      },
    });
  /** Waits until a server answers, but not for one that ended. */
  const answers = (child, name, address) =>
    Promise.race([
      until(name, 90, async () => (await fetch(address)).ok),
      new Promise((_, fail) =>
        child.once('exit', () =>
          fail(new Error(`${name} ended: ${readFileSync(join(logs, name), 'utf8')}`)),
        ),
      ),
    ]);

  const stop = async () => {
    for (const child of running.reverse()) {
      if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null)
        continue;
      const ended = new Promise((done) => child.once('exit', done));
      process.kill(-child.pid, 'SIGTERM');
      const inTime = await Promise.race([
        ended.then(() => true),
        pause(5000).then(() => false),
      ]);
      if (!inTime) process.kill(-child.pid, 'SIGKILL');
    }
  };
  try {
    // The private message bus of the walk has no password store yet.
    start(
      'keys',
      'gnome-keyring-daemon',
      ['--foreground', '--unlock', '--components=secrets'],
      {
        input: 'only for this walk',
      },
    );
    const data = `--persist-to '${join(logs, 'data')}'`;
    const tables = own('db:local', data);
    const code = await new Promise((done) => tables.once('exit', done));
    if (code !== 0) throw new Error(`The tables of the service ended with ${code}.`);
    await answers(own('dev:api', data), 'dev-api.txt', `${API}/api/session`);
    // One folder serves one page at a time.
    const page = own('dev', '--host 127.0.0.1 --port 5173 --strictPort');
    await answers(page, 'dev.txt', `${SITE}/app`);
  } catch (error) {
    await stop();
    throw error;
  }

  return {
    stop,
    /** How often the service refused, because the account had reached a limit. */
    limits: () =>
      readFileSync(join(logs, 'dev-api.txt'), 'utf8').match(/ 429 /g)?.length ?? 0,
    /** A window of its own, with its own sign-in, as on another device. */
    async phone(name) {
      const at = port + running.length;
      start(`phone-${name}`, 'google-chrome', [
        '--headless=new',
        `--remote-debugging-port=${at}`,
        `--user-data-dir=${join(logs, `chrome-${name}`)}`,
        '--window-size=412,915',
        '--lang=en-GB',
        '--password-store=basic',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-sync',
        'about:blank',
      ]);
      const page = await chromium(at);
      const problems = page.problems;
      await page.send('Network.setCookie', { name: 'fixture', value: name, url: SITE });
      await page.send('Page.addScriptToEvaluateOnNewDocument', {
        source: 'performance.setResourceTimingBufferSize(5000)',
      });
      await page.send('Emulation.setDeviceMetricsOverride', {
        width: 412,
        height: 915,
        deviceScaleFactor: 2,
        mobile: true,
      });
      return {
        ...hands({
          page: () => page,
          pictures,
          name: `phone-${name}-`,
          // “More” is a page of the phone.
          openers: [],
          old: [DEVICES.slower, DEVICES.refresh],
        }),
        problems,
        goTo: (path) => page.send('Page.navigate', { url: SITE + path }),
        /** An answer that the page itself would not send. */
        async answerPast(answer) {
          await page.run(answerPast, answer);
          return until('an answer of the computer', 60, () =>
            page.run(() => window.walkAnswer),
          );
        },
      };
    },
  };
}
