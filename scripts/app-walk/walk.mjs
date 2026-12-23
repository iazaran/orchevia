// Use the finished app like a person: first start, a run, every page, an approval,
// quit and start again. A program that only opens its window passes no step here.
//
//   node scripts/app-walk/walk.mjs <program> [folder for screenshots]
//
// It drives the app it starts itself, with the data folder of this account or of
// HOME, so give it a fresh one. docs/development.md says how each system is driven.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { mac } from './mac.mjs';
import { chromium, until, webkit } from './page.mjs';
import { walk } from './scenario.mjs';

const [program, shots] = process.argv.slice(2);
if (!program) {
  console.error('usage: walk.mjs <program> [folder for screenshots]');
  process.exit(2);
}
if (shots) mkdirSync(shots, { recursive: true });
const port = Number(process.env.APP_WALK_PORT ?? 9333);

const drivers = {
  // verify-windows-app.ps1 lets WebView2 listen on this port.
  win32: () => chromium(port),
  linux: () => webkit(port),
  darwin: (pid) => mac(pid),
};
// How a person quits: closing the window, or Quit in the menu of a Mac.
const quits = {
  win32: (pid) => spawnSync('taskkill', ['/PID', String(pid)]),
  linux: (pid) => process.kill(pid, 'SIGTERM'),
  darwin: (_, driver) => driver.menu('Quit'),
};

async function open() {
  const app = spawn(resolve(program), {
    env: { ...process.env, WEBKIT_INSPECTOR_HTTP_SERVER: `127.0.0.1:${port}` },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const ended = new Promise((done) => {
    app.once('exit', (code, signal) => done(signal ?? code));
    app.once('error', (error) => done(error.message));
  });
  let over;
  void ended.then((how) => (over = String(how)));
  const kill = async () => {
    if (over === undefined) app.kill('SIGKILL');
    await ended;
  };
  let driver;
  try {
    driver = await Promise.race([
      drivers[process.platform](app.pid),
      ended.then((how) => Promise.reject(new Error('The app ended: ' + how))),
    ]);
  } catch (error) {
    await kill();
    throw error;
  }
  const alive = (action) => async (value) => {
    if (over !== undefined) throw new Error('The app ended by itself: ' + over);
    return action(value);
  };
  return {
    problems: driver.problems,
    look: alive(driver.look),
    press: alive(driver.press),
    shot: async (name) => {
      if (shots) await driver.shot(join(shots, name + '.png'));
    },
    quit: async () => {
      await quits[process.platform](app.pid, driver);
      driver.close();
      await until('the end of the app after Quit', 30, () => over !== undefined);
      // On Linux the signal itself may end it. Everything else is a crash.
      const fine = process.platform === 'linux' ? ['0', 'SIGTERM'] : ['0'];
      if (!fine.includes(over)) throw new Error('The app did not quit well: ' + over);
    },
    kill: async () => {
      driver.close();
      await kill();
    },
  };
}

try {
  await walk(open);
  console.log('Used the app from its first start to a restart.');
  process.exit(0);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
